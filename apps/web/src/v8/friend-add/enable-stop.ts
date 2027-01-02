import type { Stop, StopFix } from '@/components/shared/stop-notice'
import type { Step } from './editor-model'

/** 直す所。 */
export type FriendAddFixPart = 'who' | 'when' | 'hours' | 'condition' | 'greeting' | 'actions'
type Place = { label: string; step: Step; part: FriendAddFixPart }

const PLACES = {
  who: { label: '友だち追加URLを選ぶ', step: 'routes', part: 'who' },
  when: { label: '期間を見直す', step: 'routes', part: 'when' },
  condition: { label: '対象の条件を見直す', step: 'routes', part: 'condition' },
  hours: { label: '送る時間帯を見直す', step: 'message', part: 'hours' },
  greeting: { label: '最初に送るものを見直す', step: 'message', part: 'greeting' },
  actions: { label: 'あわせて行うことを見直す', step: 'actions', part: 'actions' },
} as const satisfies Record<FriendAddFixPart, Place>
const ORDER = Object.keys(PLACES) as FriendAddFixPart[]

/** サーバーの確認の鍵と文から、直す所を決める。条件の文にはシナリオの言葉も入るので、条件を先に見る。 */
function partOf({ key, detail }: { key: string; detail: string }): FriendAddFixPart {
  if (key === 'actions') return 'actions'
  if (detail.includes('条件')) return detail.includes('流入条件') ? 'who' : 'condition'
  if (detail.includes('友だち追加URL')) return 'who'
  if (detail.includes('シナリオ')) return 'greeting'
  if (detail.includes('時間帯')) return 'hours'
  return detail.includes('期間') ? 'when' : 'condition'
}

/** サーバーの確認で足りなかった物から、手順の並びで最初に直す1つを選ぶ。テストと二重送信の設定は任意なので止めない。 */
export function friendAddStopOf(checks: ReadonlyArray<{ key: string; status: string; label?: string; detail?: string | null }>, fixOf: (place: Place) => StopFix): Stop | null {
  const failed = checks.filter((check) => check.status === 'failed').map((check) => {
    const detail = check.detail || check.label || ''
    // 直し方はボタンで出すので、理由の1文目だけを使う。
    return { detail: detail.split('。')[0] + '。', part: partOf({ key: check.key, detail }) }
  }).sort((a, b) => ORDER.indexOf(a.part) - ORDER.indexOf(b.part))[0]
  if (!failed) return null
  return { message: failed.detail, fix: fixOf(PLACES[failed.part]) }
}
