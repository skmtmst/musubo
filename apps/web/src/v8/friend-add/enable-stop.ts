import type { Stop, StopFix } from '@/components/shared/stop-notice'
import type { Step } from './editor-model'

/** 直す所。`part` は、詳細の画面の右の欄で開く1項目。 */
export type FriendAddFixPart = 'who' | 'when' | 'condition' | 'greeting' | 'actions' | 'resend'
type Place = { label: string; step: Step; part: FriendAddFixPart }

const PLACES = {
  who: { label: '友だち追加URLを選ぶ', step: 'routes', part: 'who' },
  when: { label: '期間や時間を見直す', step: 'routes', part: 'when' },
  condition: { label: '対象の条件を見直す', step: 'routes', part: 'condition' },
  greeting: { label: '最初に送るものを見直す', step: 'message', part: 'greeting' },
  resend: { label: '送らない時間を決める', step: 'message', part: 'resend' },
  actions: { label: 'あわせて行うことを見直す', step: 'actions', part: 'actions' },
} as const satisfies Record<FriendAddFixPart, Place>
const ORDER = Object.keys(PLACES) as FriendAddFixPart[]

/** サーバーの確認の鍵と文から、直す所を決める。条件の文にはシナリオの言葉も入るので、条件を先に見る。 */
function partOf({ key, detail }: { key: string; detail: string }): FriendAddFixPart {
  if (key === 'duplicate_prevention') return 'resend'
  if (key === 'actions') return 'actions'
  if (detail.includes('条件')) return detail.includes('流入条件') ? 'who' : 'condition'
  if (detail.includes('友だち追加URL')) return 'who'
  if (detail.includes('シナリオ')) return 'greeting'
  return /期間|時間帯/.test(detail) ? 'when' : 'condition'
}

/** 有効にする前に、最初に直す1つ。手順の並びで先の物から出す。 */
export function friendAddStopOf({ saved, checks, testOk, save, test, placeOf }: {
  saved: boolean
  checks: ReadonlyArray<{ key: string; status: string; detail: string }> | null
  testOk: boolean
  save: StopFix
  test: StopFix
  /** その場所へ移るボタン。今の画面から移れない時は、場所を案内する文を返す。 */
  placeOf: (place: Place) => StopFix | string
}): Stop {
  if (!saved) return { message: '下書きがまだ保存されていません。', fix: save }
  const failed = (checks ?? []).filter((check) => check.status !== 'passed').map((check) => ({ check, part: partOf(check) }))
    .sort((a, b) => ORDER.indexOf(a.part) - ORDER.indexOf(b.part))[0]
  if (failed) {
    const message = failed.part === 'resend' ? '同じ人に何度も送らない設定がオフになっています。' : failed.check.detail
    const place = placeOf(PLACES[failed.part])
    return typeof place === 'string' ? { message: `${message}${place}` } : { message, fix: place }
  }
  return testOk ? { message: '設定を確かめられませんでした。しばらくおいてから、もう一度押してください。' } : { message: 'テストで判定がまだ通っていません。', fix: test }
}
