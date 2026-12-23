/*
 * 運用者へのお知らせを自動で出せる「きっかけ」の一覧。画面側の唯一の出どころ。
 *
 * **value は Worker の登録簿(apps/worker/src/services/operator-notification-
 * registry.ts)と1件ずつ一致させる。**登録簿に無い値は、公開できても自動発火
 * しない(dispatch が unknown_event_type で断る)。つまり運用者から見ると
 * 「公開したのに届かない」状態になるため、画面の語彙は必ず登録簿と揃える。
 *
 * ずれたら落ちるように、突き合わせの契約試験を
 * apps/worker/src/services/operator-notification-screen-contract.test.ts
 * に置いてある。片方だけに足すとそこが赤くなる。
 *
 * 作成画面と一覧画面でラベルの食い違いを防ぐため、語彙の定義を1か所に集約している。
 *
 * 登録簿と producer の両方に対応するイベントだけを選択肢として並べる
 * （producer のない種別を並べると選べるのに発火しないため）。
 */
export type OperatorEventOption = {
  value: string
  label: string
}

export const OPERATOR_EVENT_OPTIONS: readonly OperatorEventOption[] = [
  { value: 'booking_created', label: '予約が入ったとき' },
  { value: 'broadcast_completed', label: '一斉配信が終わったとき' },
  { value: 'form_submitted', label: 'フォームに回答があったとき' },
  { value: 'ec_order_received', label: '注文を受け取ったとき' },
  { value: 'nen_birthday_coupon_failed', label: '誕生日クーポンの発行に失敗したとき' },
  { value: 'common_var_expiry', label: '共通情報の期限が近づいたとき' },
  { value: 'manual_link_broken', label: 'マニュアルのリンクが開けなくなったとき' },
]

/** 作成画面の初期選択。一覧の並びの先頭にそろえる。 */
export const DEFAULT_OPERATOR_EVENT_TYPE = OPERATOR_EVENT_OPTIONS[0]!.value

/**
 * 保存済みルールのきっかけを運用者の言葉にする。
 *
 * 一覧に無い値は、登録簿から外された古いルールか、API を直接叩いて作られた
 * もの。**どちらも自動発火しないので、ラベルを作らずに注意を出す。**
 */
export function operatorEventLabel(eventType: string): string {
  return OPERATOR_EVENT_OPTIONS.find((option) => option.value === eventType)?.label
    ?? '接続先を確認してください'
}
