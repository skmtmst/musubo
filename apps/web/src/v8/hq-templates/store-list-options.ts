import type { TabItem } from '@/components/shared/tabs'
import { MessageSquare, GalleryHorizontalEnd, Image as ImageIcon, HelpCircle, Ticket, ClipboardList } from 'lucide-react'
import type { TemplateKind } from '@line-crm/shared'
import type { TemplateType } from '@/lib/hq-templates-api'
/*
 * 統括のひな形一覧を店の一覧と同じ構成で描画するための設定。
 *
 * 店の一覧（src/v8/templates/list.tsx）と同じ型（ListPage）・共通部品・CSS を使い、
 * 統括固有の「配布」要素（配布先列・配布アクション・配布済みアカウント数）だけを足す。
 * 読み書き（一覧・分類・複製・削除・配る）は呼ぶ側（console.tsx）が受け持つ。
 */

const ALL_KINDS: { kind: TemplateKind; label: string; icon: typeof MessageSquare; interpolation: boolean }[] = [
  { kind: 'message', label: 'メッセージ', icon: MessageSquare, interpolation: true },
  { kind: 'carousel', label: 'カルーセル', icon: GalleryHorizontalEnd, interpolation: true },
  { kind: 'rich_message', label: 'リッチメッセージ', icon: ImageIcon, interpolation: false },
  { kind: 'rich_video', label: 'リッチビデオ', icon: ImageIcon, interpolation: true },
  { kind: 'question', label: '質問', icon: HelpCircle, interpolation: true },
  { kind: 'coupon', label: 'クーポン', icon: Ticket, interpolation: false },
  { kind: 'research', label: 'リサーチ', icon: ClipboardList, interpolation: false },
]
/** 店のテンプレートと同じ6種類（上のタブ）。クーポンは店と同じく左メニューの「クーポン」（/hq/coupons）へ独立させた。 */
export const KIND_TABS = ALL_KINDS.filter((tab) => tab.kind !== 'coupon')

export const STARTER_SET_TAB: TabItem = { label: '初期セット', href: '/hq/templates/starter-sets' }
export function hqTemplateTabsForStarterSets(): TabItem[] {
  return [...KIND_TABS.map((tab) => ({ label: tab.label, href: `/hq/templates?kind=${tab.kind}` })), { ...STARTER_SET_TAB, current: true }]
}

export const KIND_LABEL: Record<TemplateKind, string> = Object.fromEntries(ALL_KINDS.map((tab) => [tab.kind, tab.label])) as Record<TemplateKind, string>

/** 種類ごとの言葉（店の同じ機能の一覧と同じ）。 */
export const WORDS: Record<TemplateType, { title: string; item: string; create: string; search: string; description: string; column: string }> = {
  template: { title: 'テンプレート', item: 'テンプレート', create: 'テンプレートを作る', search: '名前・本文・差し込みで探す', column: 'テンプレート', description: 'メッセージのひな形を作り、各 LINE アカウントへ配ります。配ったあとに直すと、配った先へ新しい版として届きます。' },
  form: { title: '回答フォーム', item: 'フォーム', create: 'フォームを作る', search: 'フォーム名・質問文', column: 'フォーム（質問の数）', description: '回答フォームのひな形を作り、各 LINE アカウントへ配ります。配ったあとに直すと、新しい版として届きます。' },
  tag: { title: 'タグ', item: 'タグ', create: 'タグを作る', search: 'タグ名・用途で探す', column: 'タグ', description: 'タグ（タグ・入力してもらう項目・対応の印）のひな形を作り、各 LINE アカウントへ配ります。配った先で同じ名前・色で使えます。' },
  rich_menu: { title: 'リッチメニュー', item: 'メニュー', create: 'メニューを作る', search: 'メニュー名・ボタン名', column: 'メニュー', description: 'リッチメニューのひな形を作り、各 LINE アカウントへ配ります。配った先では、そのアカウントの条件で出し分けます。' },
  scenario: { title: 'シナリオ', item: 'シナリオ', create: 'シナリオを作る', search: 'シナリオ名で探す', column: 'シナリオ', description: 'シナリオのひな形を作り、停止中の下書きとして各 LINE アカウントへ配ります。' },
}

/** 統括の左メニュー「クーポン」の言葉（店のクーポン一覧と同じ）。 */
export const COUPON_WORDS = { title: 'クーポン', item: 'クーポン', create: 'クーポンを作る', search: 'クーポンを探す', column: 'クーポン名', description: 'クーポンのひな形を作り、各 LINE アカウントへ配ります。配った先で使われた数を確かめます。' }

export type TagQuickFilter = 'outdated' | 'cleanup'

export const TAG_QUICK_FILTERS: readonly (readonly [TagQuickFilter, string])[] = [['outdated', '新しい版を未配布'], ['cleanup', '整理の候補（未使用・名前が重なっている）']]
