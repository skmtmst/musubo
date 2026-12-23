'use client'

/**
 * ビルダーが参照する、他の機能の一覧。
 *
 * タグ・友だち情報欄・シナリオ・リマインダ・テンプレートは、フォームの
 * あちこち（選択肢の動作・登録先・回答後の動作）から同じものを引く。
 * 画面ごとに読み直すと、同じ一覧を何度も取りに行くことになるので、
 * 編集画面で1回だけ読んで、この形で下へ配る。
 */
export interface FormRefs {
  tags: { id: string; name: string; groupId?: string | null }[]
  friendFields: { id: string; name: string; ecIsMaster: boolean; folderId?: string | null }[]
  scenarios: { id: string; name: string; folderId?: string | null }[]
  reminders: { id: string; name: string; folderId?: string | null }[]
  templates: { id: string; name: string; type: string; folderId?: string | null; updatedAt?: string | null }[]
  /** 「予約を入れる」欄のメニュー選び。HQなど持たない画面では空のまま */
  bookingMenus?: { id: string; name: string; durationMinutes: number; folderId?: string | null }[]
  bookingGroups?: { id: string; name: string; menuIds?: string[] }[]
  routingMenus?: { id: string; name: string; durationMinutes: number; folderId?: string | null }[]
  routingMenuStaff?: Record<string, { id: string; name: string }[]>
  bookingGroupsError?: boolean
  /** メニューごとの担当選び。読んでいないメニューは不在＝まだ読んでいない */
  bookingMenuStaff?: Record<string, { id: string; name: string }[]>
  /** 見る権限が無くて候補を読めなかった種類。候補が空でも、設定済みの値は消えていない。 */
  restricted?: Partial<Record<RestrictableRef, true>>
}

export type RestrictableRef = 'tags' | 'friendFields' | 'scenarios' | 'reminders' | 'templates'

/** 候補に無い値の呼び方。見る権限が無い種類は「消えた」と言い切らない。 */
export function missingRefName(refs: FormRefs | undefined, kind: RestrictableRef, gone: string): string {
  if (!refs?.restricted?.[kind]) return gone
  return { tags: '見る権限のないタグ', friendFields: '見る権限のない項目', scenarios: '見る権限のないシナリオ', reminders: '見る権限のないリマインダ', templates: '見る権限のないテンプレート' }[kind]
}

export const EMPTY_REFS: FormRefs = {
  tags: [],
  friendFields: [],
  scenarios: [],
  reminders: [],
  templates: [],
}

/** 入力欄の見た目。編集画面のどこでも同じ枠にする。 */
export const fieldInput =
  'border-hairline rounded-control bg-canvas text-ink focus:ring-accent w-full border px-3 py-2 text-sm focus:ring-2 focus:outline-none'

export const fieldSelect =
  'border-hairline rounded-control bg-canvas text-ink focus:ring-accent border px-3 py-2 text-sm focus:ring-2 focus:outline-none'

/** 小さめの入力欄。表の中で使う。 */
export const cellInput =
  'border-hairline rounded-control bg-canvas text-ink focus:ring-accent w-full border px-2 py-1.5 text-sm focus:ring-2 focus:outline-none'

/** 押せる小さなボタン（追加・複製など）。 */
export const miniButton =
  'text-accent-deep hover:bg-accent-soft rounded-control px-2 py-1 text-xs font-medium transition-colors'

/** 選ぶ欄へ渡す候補の状態。見る権限が無い種類だけ 'forbidden'、ほかは今の扱いのまま。 */
export function refCandidatesStatus(refs: FormRefs | undefined, kind: RestrictableRef): 'forbidden' | undefined {
  return refs?.restricted?.[kind] ? 'forbidden' : undefined
}
