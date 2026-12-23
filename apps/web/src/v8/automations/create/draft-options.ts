import type { Automation } from '@line-crm/shared';
import { AUTOMATION_DRAFT_ACTION_OPTIONS, AUTOMATION_DRAFT_TRIGGER_OPTIONS } from '@line-crm/shared';

/*
 * 「だれに」の条件は一斉配信・シナリオと同じ共通部品 `ConditionBuilder` を使い、
 * Worker の SegmentCondition と同じ保存形式に統一する。
 */

// 下書きの作成・保存は `/automations` の権限キーで判定する。
// owner/admin は常に許可し、権限キーを持つスタッフも許可する（最終認可はサーバー側）。

/**
 * ルール作成画面の選択肢定義。
 * タイトル重複を避けるため画面名は `usePageTitle` でトップバーへ渡し、保存は下部固定バーに置く。
 */

/**
 * 画面に出すきっかけ一覧。共有の正本 `AUTOMATION_DRAFT_TRIGGER_OPTIONS` と一致する
 * 実行可能な種別のみを描画し、補足説明文だけ画面側で付与する。
 */
export const EVENT_NOTES: Record<string, string> = {
  friend_add: '友だち追加のとき。ブロック解除では動きません。',
  message_received: '友だちからのトークが届いたとき。含まれる言葉で絞れます。',
  tag_change: '選んだタグが付いたとき・外れたときに動きます。下でどちらかを選びます。',
  form_submitted: '回答が保存されたとき。フォームを指定できます。',
  link_clicked: '計測リンクが押されたとき。リンクを指定できます。',
  calendar_booked: '予約が確定したとき。種類やメニューで絞れます。',
  datetime: '一度だけ。5分刻みで動き、対象の友だちを選びます。',
  daily: '毎日決まった時刻に、対象の友だちへ動きます。',
  weekly: '毎週決まった曜日・時刻に、対象の友だちへ動きます。',
  'ec.order.confirmed': 'EC連携で注文確定が記録された人に動きます。',
}

export const EVENTS: ReadonlyArray<{ value: Automation['eventType']; label: string; note: string }> =
  AUTOMATION_DRAFT_TRIGGER_OPTIONS.map((option) => ({
    value: option.value as Automation['eventType'],
    label: option.label,
    note: EVENT_NOTES[option.value] ?? '',
  }))

/**
 * きっかけを「人の動き」と「決めた時刻」に分け、
 * よく使う3件だけを最初に出す。残りは検索または「すべてを見る」で開ける。
 */
/* 並びは共有の正本 `AUTOMATION_DRAFT_TRIGGER_OPTIONS` と同じ順を保つ。 */
export const TRIGGER_EVENT_GROUPS: ReadonlyArray<{ id: string; label: string; values: readonly string[] }> = [
  { id: 'people', label: '友だちやお客さんの動き', values: ['friend_add', 'message_received', 'tag_change', 'form_submitted', 'link_clicked', 'calendar_booked', ...AUTOMATION_DRAFT_TRIGGER_OPTIONS.filter(option => option.value.startsWith('restaurant.')).map(option => option.value)] },
  { id: 'schedule', label: '決めた時刻・曜日', values: ['datetime', 'daily', 'weekly'] },
  { id: 'ec', label: 'ECの出来事', values: ['ec.order.confirmed'] },
]

export const REPRESENTATIVE_TRIGGER_EVENTS: readonly string[] = ['friend_add', 'message_received', 'tag_change']

/** 言葉で絞れるきっかけ。ほかは本文を持たないので条件欄を出さない。 */
export const KEYWORD_EVENTS: ReadonlyArray<string> = ['message_received']

/**
 * 画面に出す「すること」一覧（共有の正本から描画する）。
 * 下書きAPIが受け付ける処理種別と一致させ、未対応種別は選択肢に出さない。
 */
export const ACTIONS: ReadonlyArray<{ value: string; label: string }> = [...AUTOMATION_DRAFT_ACTION_OPTIONS]

/*
 * この画面で中身を作れる「すること」。担当へ知らせる（notify_staff）は知らせのルールを
 * 選ぶ口がこの画面に無く、選ぶと文面の送信として保存されてしまう（管理画面 の器でも同じ）。
 * 作れるものだけを並べる。
 */
export const EDITABLE_ACTIONS = ACTIONS.filter((action) => action.value !== 'notify_staff')

/* 代表3件のカードの短い説明。ほかは EVENT_NOTES をそのまま出す。 */
export const TRIGGER_SHORT_NOTES: Record<string, string> = {
  friend_add: '友だち追加で動きます',
  message_received: '届いたトークの言葉で絞れます',
  tag_change: '選んだタグの付け外しで動きます',
}
