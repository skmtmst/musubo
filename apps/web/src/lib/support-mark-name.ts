import { CHAT_SUPPORT_STATUS } from '@line-crm/shared'

const SEEDED_DONE_ID = 'mark_done'
const SEEDED_DONE_NAME = '解決済'
const SEEDED_DONE_COLORS = ['#10B981', '#16A34A']

/**
 * 初めから入っている「終わった」の対応マークを、受信箱と同じ言葉（対応済み）で見せる。
 * データの名前・ID・条件は変えない。店が自分で付けた名前は、同じ言葉でもそのまま出す
 * （初めからの物は、決まった ID か、初めからの色で見分ける）。
 */
export function withSupportMarkLabel<T extends { id: string; name: string; color?: string | null }>(mark: T): T {
  if (mark?.name !== SEEDED_DONE_NAME) return mark
  const seeded = mark.id === SEEDED_DONE_ID || SEEDED_DONE_COLORS.includes(mark.color?.toUpperCase() ?? '')
  return seeded ? { ...mark, name: CHAT_SUPPORT_STATUS.resolved.label } : mark
}
