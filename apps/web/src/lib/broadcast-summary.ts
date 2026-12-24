/*
 * 一覧に出す「何を・誰に送ったか」の要約。
 *
 * 一覧は**送ったあとに確かめる**ための画面でもある。ここが違うものを
 * 出していると、確かめたつもりで確かめられていない。
 *
 * 実際に間違っていた:
 *   - 種別は text / image / Flex の3つしか見ていなかったので、
 *     スタンプもカルーセルも位置情報も**すべて「Flex」**と出ていた
 *   - 宛先は「全員」か「タグ指定」の2つしか見ていなかったので、
 *     詳細条件で絞った配信も**「タグ指定」**と出ていた
 */

import { flexSummary } from './flex-summary'
import type { SegmentCondition } from './segment-condition'
import { formatNumber } from '@/lib/format'

const TYPE_LABELS: Record<string, string> = {
  text: 'テキスト',
  image: '写真',
  flex: 'カード型',
  imagemap: 'リッチメッセージ',
  silent: '返信しない',
  location: '位置情報',
  video: '動画',
  audio: '音声',
  sticker: 'スタンプ',
  carousel: 'カルーセル',
  card_message: 'カルーセル',
  rich_message: 'リッチメッセージ',
  rich_video: 'リッチビデオ',
  coupon: 'クーポン',
  research: 'リサーチ',
}

/**
 * 送るものの種別。知らない種別はそのまま出す（「Flex」と嘘をつかない）。
 *
 * **ただし「無い」をそのまま出さない。** 種別が入っていない配信で
 * 詳細画面が「1通（undefined）」と出していた。
 * 知らない種別を出すのは、内部の名前でも運用者の手がかりになるからで、
 * `undefined` は手がかりにならない。
 */
export function messageTypeLabel(messageType: string | null | undefined): string {
  if (!messageType) return '種別なし'
  return Object.hasOwn(TYPE_LABELS, messageType) ? TYPE_LABELS[messageType] : messageType
}

/**
 * 本文の抜粋。
 *
 * テキスト以外は中身が JSON なので、そのまま出すと `{"packageId":…}` が
 * 並ぶ。種別ごとに「見て分かる1行」にする。
 */
export function contentExcerpt(messageType: string, messageContent: string, limit = 40): string {
  const trimmed = (messageContent ?? '').trim()
  if (!trimmed) return ''

  if (messageType === 'flex') return flexSummary(trimmed, limit)

  if (messageType === 'text') {
    const oneLine = trimmed.replace(/\s+/g, ' ')
    return oneLine.length > limit ? `${oneLine.slice(0, limit)}…` : oneLine
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // 読めないものは種別だけ出す。壊れた JSON を一覧に流さない。
    return messageTypeLabel(messageType)
  }

  if (messageType === 'carousel' && Array.isArray(parsed)) {
    const first = parsed[0] as { title?: unknown; text?: unknown } | undefined
    const head = typeof first?.title === 'string' && first.title
      ? first.title
      : typeof first?.text === 'string' ? first.text : ''
    return head ? `${head}（${formatNumber(parsed.length)}枚）` : `カルーセル ${formatNumber(parsed.length)}枚`
  }

  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<string, unknown>
  if (messageType === 'imagemap') return obj.video ? 'リッチビデオ' : 'リッチメッセージ'
  if (messageType === 'location') {
    const title = typeof obj.title === 'string' ? obj.title : ''
    const address = typeof obj.address === 'string' ? obj.address : ''
    return [title, address].filter(Boolean).join(' / ') || '位置情報'
  }
  if (messageType === 'sticker') {
    return `スタンプ ${String(obj.packageId ?? '')}-${String(obj.stickerId ?? '')}`
  }
  if (messageType === 'audio') {
    const ms = Number(obj.duration)
    return Number.isFinite(ms) && ms > 0 ? `音声 ${Math.round(ms / 1000)}秒` : '音声'
  }
  return messageTypeLabel(messageType)
}

/** 送る相手をまだ選んでいない下書き（タグ未指定＋未選択の印）。全員とは読まない。 */
export function isAudienceUnselected(broadcast: { targetType: string; targetTagId?: string | null; draftPayload?: Record<string, unknown> | null }): boolean {
  return broadcast.targetType === 'tag' && !broadcast.targetTagId && broadcast.draftPayload?.draftTargetMode === 'unselected'
}

/**
 * 宛先の要約。
 *
 * 条件は `is_following`（ブロック中を外す）を必ず含んでいる。これは
 * どの配信にも付くので、数え上げからは外す。付けたまま数えると
 * 「全員に送った配信」まで「詳細条件 1件」と出る。
 */
export function audienceSummary(
  broadcast: {
    targetType: string
    targetTagId?: string | null
    segmentConditions?: SegmentCondition | null
    draftPayload?: Record<string, unknown> | null
  },
  tagName: (id: string) => string | null,
  /**
   * シナリオ名を引く（BROADCAST-15）。
   * 渡さない画面では「指定のシナリオを購読中」のまま。渡したのに
   * 引けないときは、消えたことが分かる「シナリオ（削除済み）」にする。
   */
  scenarioName?: (id: string) => string | null,
): string {
  if (broadcast.targetType === 'multi-account-dedup') return '複数アカウント（重複除外）'
  if (broadcast.targetType === 'all') return '友だち全員'
  if (broadcast.targetType === 'tag') {
    if (isAudienceUnselected(broadcast)) return '送る相手は未選択'
    const name = broadcast.targetTagId ? tagName(broadcast.targetTagId) : null
    return name ? `タグ：${name}` : 'タグ（削除済み）'
  }

  const condition = broadcast.segmentConditions
  if (!condition) return '条件なし'

  const rules = (condition.rules ?? []).filter((r) => r.type !== 'is_following')
  const groups = condition.groups ?? []

  // よく使う形は言葉にする。「詳細条件 1件」より読みやすい。
  if (groups.length === 0 && rules.length === 0) return '友だち全員'
  if (groups.length === 0 && rules.length === 1) {
    const rule = rules[0]
    if (rule.type === 'tag_exists' && typeof rule.value === 'string') {
      const name = tagName(rule.value)
      return name ? `タグ：${name}` : 'タグ（削除済み）'
    }
    if (rule.type === 'scenario_subscribed') {
      const scenarioId = typeof rule.value === 'string' ? rule.value : ''
      if (!scenarioId) return 'シナリオ購読中の全員'
      // BROADCAST-15: 名前を引ける画面では「シナリオ：名前」を出す。
      // 引けない（削除済み）ときは、あったことだけは分かる表記にする。
      if (!scenarioName) return '指定のシナリオを購読中'
      const name = scenarioName(scenarioId)
      return name ? `シナリオ：${name}` : 'シナリオ（削除済み）'
    }
    if (rule.type === 'broadcast_link_clicked') {
      // 追送で来る条件。配信の名前までは引けないので「この配信」と出す。
      const clicked = (rule.value as { clicked?: boolean } | null)?.clicked === true
      return clicked ? 'この配信のリンクを押した人' : 'この配信のリンクを押していない人'
    }
  }

  const count = rules.length + groups.reduce((n, g) => n + (g.rules?.length ?? 0), 0)
  return `詳細条件 ${formatNumber(count)} 件`
}

/**
 * 宛先の要約に、タグ名・シナリオ名のどちらが要るか（監査 WEB310）。
 *
 * 名前の読み込みが片方だけ失敗したとき、失敗した側を空の一覧にして
 * 要約すると、実在するタグ・シナリオが「削除済み」と出る。要る側が
 * 読めていないときは、要約せず「確認できませんでした」にする。
 */
export function audienceNamesNeeded(broadcast: {
  targetType: string
  segmentConditions?: SegmentCondition | null
}): { tags: boolean; scenarios: boolean } {
  if (broadcast.targetType === 'tag') return { tags: true, scenarios: false }
  // audienceSummary が名前を引くのは「条件が1行だけ」のときだけ。同じ形を見る。
  const condition = broadcast.segmentConditions
  const rules = (condition?.rules ?? []).filter((rule) => rule.type !== 'is_following')
  if (!condition || (condition.groups ?? []).length > 0 || rules.length !== 1) return { tags: false, scenarios: false }
  const only = rules[0]
  return {
    tags: only.type === 'tag_exists' && typeof only.value === 'string',
    scenarios: only.type === 'scenario_subscribed' && typeof only.value === 'string' && only.value !== '',
  }
}

/** 読めた側だけで要約してよいか。要る側が1つでも読めていなければ false。 */
export function audienceNamesUsable(
  needed: { tags: boolean; scenarios: boolean },
  loaded: { tags: boolean; scenarios: boolean },
): boolean {
  return (!needed.tags || loaded.tags) && (!needed.scenarios || loaded.scenarios)
}

/**
 * 一覧の1行目に出す「内容／種別」。
 *
 * `contentExcerpt` は読めない中身のとき**種別の名前をそのまま返す**ので、
 * 素直につなぐと「写真／写真」「カルーセル／カルーセル」になる。
 * 同じ語を2度出しても何も分からないので、その場合は種別だけにする。
 */
export function rowExcerpt(messageType: string, messageContent: string): string {
  const label = messageTypeLabel(messageType)
  const excerpt = contentExcerpt(messageType, messageContent)
  if (!excerpt) return label
  if (excerpt === label) return label
  return `${excerpt}／${label}`
}
