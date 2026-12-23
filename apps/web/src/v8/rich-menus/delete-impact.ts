import { knownValue } from '@/lib/known-value'
import type { RichMenuDeleteImpact } from '@/lib/api'
import { formatNumber } from '@/lib/format'

/**
 * リッチメニューを削除したときの影響。
 *
 * **削除したあとに何が起きるかを、押す前に示す。**
 * 「消えるもの・残るもの・戻せない」に加えて、
 * **表示中の人数・次に出るメニュー・切替元・自動応答の参照**も合わせて伝える。
 */

/** 取得元が無い値。実値の0とは別。 */
export const NOT_AVAILABLE = '—（未取得）'

export type DeleteImpactRequest = {
  accountId: string
  groupId: string
  generation: number
}

/** 遅い応答が、いま開いている削除確認のものかを判定する。 */
export function sameDeleteImpactRequest(
  current: DeleteImpactRequest | null,
  expected: DeleteImpactRequest,
): boolean {
  return current?.accountId === expected.accountId
    && current.groupId === expected.groupId
    && current.generation === expected.generation
}

/** Workerが返した影響が、要求したアカウントとメニューのものかを確かめる。 */
export function impactMatchesRequest(
  impact: RichMenuDeleteImpact,
  request: DeleteImpactRequest,
): boolean {
  return impact.group.accountId === request.accountId && impact.group.id === request.groupId
}

function validAudienceCount(audience: RichMenuDeleteImpact['currentAudience'] | null | undefined): number | null {
  const value = audience?.value
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * いま表示している人数。
 *
 * `value` が `null` のときは**0人ではない**。値があっても `partial` なら、
 * 割り当て台帳の記録開始前を含まないことを理由として添える。
 */
export function audienceText(audience: RichMenuDeleteImpact['currentAudience']): string {
  const count = validAudienceCount(audience)
  if (count === null) return NOT_AVAILABLE
  return `${formatNumber(count)} 人`
}

export function audienceReason(audience: RichMenuDeleteImpact['currentAudience']): string | null {
  const count = validAudienceCount(audience)
  if (count !== null && audience.state === 'partial') {
    return '記録開始後に確認できた人数です。開始前の割り当ては含みません。'
  }
  if (count !== null) return null
  return '誰に出ているかの記録がまだ無いため、人数は数えられません。'
}

/**
 * 次に出るメニュー。
 *
 * **「必ずこれが出ます」とは言えない。** 友だちごとの条件で決まるので、
 * 契約も `guaranteedGroupId: null` を返す。候補を並べて、決まらないことを
 * そのまま書く。
 */
export function nextDisplayText(next: RichMenuDeleteImpact['nextDisplay'], audience?: RichMenuDeleteImpact['currentAudience']): string {
  if (next.candidates.length === 0) {
    if (audience?.value === 0 && audience.state === 'available') return 'このメニューを表示中の友だちはいません。'
    if (audience?.value != null && audience.value > 0) return 'このメニューを削除すると、リッチメニューが出なくなる友だちがいます。'
    return 'このメニューを削除すると、リッチメニューが出なくなる友だちがいる場合があります。'
  }
  const names = next.candidates.map((c) => c.name).join('・')
  return `友だちごとの条件で決まります。候補は ${names} です。`
}

const REFERENCE_KIND = {
  automation: 'オートメーション',
  common_action: '共通アクション',
} as const

export function referenceKindText(kind: RichMenuDeleteImpact['operationalReferences'][number]['kind']): string {
  return knownValue<string>(REFERENCE_KIND, kind, '使われている場所')
}

const BLOCKER_TEXT = {
  published: 'LINEに登録中です。先に取り下げてください。',
  publishing: 'いまLINEへ反映しています。終わってからもう一度お試しください。',
  default_for_all: 'すべての友だちの既定になっています。ほかのメニューを既定にしてください。',
  line_resources: 'LINE上にこのメニューが残っています。先に取り下げてください。',
  incoming_switches: 'ほかのメニューからの切替先になっています。切替を外してください。',
  operational_references: '自動処理から使われています。参照を外してください。',
} as const

/** サーバが新しい種を増やしたときに文言を空白にしないための予備。 */
export const UNKNOWN_BLOCKER_TEXT = '確認が必要な項目があります。最新の状態を読み直してください。'

/**
 * 消せない理由。
 *
 * **内部の記号をそのまま出さない。** `blockers` は `published` のような
 * 英語の合図なので、何をすればよいかの日本語へ置き換える。
 * 知らない種が来たら予備の文言にする。
 */
export function blockerTexts(blockers: RichMenuDeleteImpact['blockers']): string[] {
  return blockers.map((key) => knownValue<string>(BLOCKER_TEXT, key, UNKNOWN_BLOCKER_TEXT))
}

const ACTION_TEXT = {
  delete: '削除できます。',
  unpublish: '先にLINEから取り下げてください。',
  review_references: '使われている場所を先に外してください。',
} as const

export function recommendedActionText(action: RichMenuDeleteImpact['recommendedAction']): string {
  return knownValue<string>(ACTION_TEXT, action, '操作を確認できません。')
}

/**
 * 消してよいか。
 *
 * **`canDelete` と `blockers` の両方を見る。** どちらか一方だけだと、
 * 片方が更新されたときに押せてしまう組み合わせが残る。
 */
export function canDelete(input: {
  impact: RichMenuDeleteImpact | null
  busy: boolean
}): boolean {
  if (!input.impact || input.busy) return false
  return input.impact.canDelete && input.impact.blockers.length === 0
}

/**
 * 409 の返事に入っている最新の影響を、型を確かめて取り出す。
 *
 * **消せると出したまま失敗を出さない。** 削除の直前に状態が変わると
 * Workerは409と一緒に**その時点の影響**を返す。古い「消せます」を
 * 窓に残したままにすると、何が変わったのか読めない。
 *
 * `unknown` を素通ししない——形が違うものを入れると、次の描画で落ちる。
 */
export function impactFromError(data: unknown): RichMenuDeleteImpact | null {
  if (typeof data !== 'object' || data === null) return null
  const raw = data as Record<string, unknown>
  const body = (typeof raw.data === 'object' && raw.data !== null ? raw.data : raw) as Record<string, unknown>
  if (typeof body.canDelete !== 'boolean') return null
  if (!Array.isArray(body.blockers)) return null
  if (typeof body.group !== 'object' || body.group === null) return null
  const group = body.group as Record<string, unknown>
  if (typeof group.id !== 'string' || typeof group.accountId !== 'string') return null
  if (typeof body.currentAudience !== 'object' || body.currentAudience === null) return null
  if (typeof body.nextDisplay !== 'object' || body.nextDisplay === null) return null
  const nextDisplay = body.nextDisplay as Record<string, unknown>
  if (!Array.isArray(nextDisplay.candidates)) return null
  if (!Array.isArray(body.incomingSwitches) || !Array.isArray(body.operationalReferences)) return null
  return body as unknown as RichMenuDeleteImpact
}

/** 消せない理由の短い言い方（：「何になっているか」だけ。外し方は右の操作）。 */
export function blockerLabel(key: string, impact: RichMenuDeleteImpact): string {
  switch (key) {
    case 'default_for_all': return impact.group.status !== 'published'
      ? impact.canClearDraftDefault === true
        ? '未公開の下書きに既定の印が付いている'
        : '既定の印があり、LINE側の状態を確認できない'
      : 'すべての友だちの既定になっている'
    case 'published': return 'LINEに登録されている'
    case 'line_resources': return 'LINE上にこのメニューが残っている'
    case 'publishing': return 'いまLINEへ反映している'
    case 'incoming_switches': {
      const names = [...new Set(impact.incomingSwitches.map((sw) => sw.sourceGroupName))]
      return names.length === 1 ? `「${names[0]}」の切替先になっている` : `${names.length}つのメニューの切替先になっている`
    }
    case 'operational_references': {
      const refs = impact.operationalReferences.map((ref) => `${referenceKindText(ref.kind)}「${ref.ownerName}」`)
      return refs.length > 0 ? `${refs.join('・')}から使われている` : '自動処理から使われている'
    }
    default: return blockerTexts([key as RichMenuDeleteImpact['blockers'][number]])[0]
  }
}
