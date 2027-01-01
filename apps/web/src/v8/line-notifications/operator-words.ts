/*
 * 運用者へのお知らせの言葉と選びもの（★V8 operator-edit.tsx が使う）。
 *
 * きっかけの一覧（EVENT_OPTIONS）は app/line-notifications/operator-event-options.ts の写し。
 * 正本はあちら（Worker の登録簿との突き合わせ試験が読む）。写しがずれたら
 * operator-edit.test.tsx の「きっかけの写しが正本と同じ」が落ちる。
 */
export const EVENT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'booking_created', label: '予約が入ったとき' },
  { value: 'broadcast_completed', label: '一斉配信が終わったとき' },
  { value: 'form_submitted', label: 'フォームに回答があったとき' },
  { value: 'ec_order_received', label: '注文を受け取ったとき' },
  { value: 'nen_birthday_coupon_failed', label: '誕生日クーポンの発行に失敗したとき' },
  { value: 'common_var_expiry', label: '共通情報の期限が近づいたとき' },
  { value: 'manual_link_broken', label: 'マニュアルのリンクが開けなくなったとき' },
]

export const DEFAULT_EVENT_TYPE = EVENT_OPTIONS[0]!.value

export const THRESHOLD_OPTIONS = [
  { value: 'one', label: '1件でも' },
  { value: 'three', label: '3件たまったら' },
  { value: 'ten', label: '10件たまったら' },
]

export const IMPORTANCE_OPTIONS = [
  { value: 'normal', label: 'ふつう' },
  { value: 'important', label: '重要' },
  { value: 'urgent', label: '緊急' },
]

export const SCHEDULE_OPTIONS = [
  { value: 'anytime', label: 'いつでも' },
  { value: 'business_hours', label: '営業時間だけ' },
  { value: 'morning_digest', label: '翌朝にまとめる' },
]

export const DEDUPE_OPTIONS = [
  { value: '0', label: '重ねず、その都度知らせる' },
  { value: '10', label: '10分のあいだは1回だけ' },
  { value: '30', label: '30分のあいだは1回だけ' },
  { value: '60', label: '1時間のあいだは1回だけ' },
]

/* 宛先の取得失敗時に保存を止める案内。宛先が回復したらこの文言だけを消す。 */
export const RECIPIENTS_SAVE_GUARD_MESSAGE =
  '受け取る人を読み込めませんでした。上の「もう一度読み込む」で取り直してから保存してください。'

/** 保存ずみのお知らせの条件を、画面の値へ戻す。 */
export function readConditions(rule: { conditions: Record<string, unknown> }) {
  const conditions = rule.conditions
  return {
    teamId: typeof conditions.teamId === 'string' ? conditions.teamId : '',
    threshold: typeof conditions.threshold === 'string' ? conditions.threshold : 'one',
    importance: typeof conditions.importance === 'string' ? conditions.importance : 'normal',
    recipientIds: Array.isArray(conditions.recipientIds)
      ? conditions.recipientIds.filter((id): id is string => typeof id === 'string')
      : [],
    schedule: typeof conditions.schedule === 'string' ? conditions.schedule : 'anytime',
    dedupeMinutes: typeof conditions.dedupeMinutes === 'number' ? String(conditions.dedupeMinutes) : '10',
    onlyAvailable: conditions.onlyAvailable === true,
  }
}

/* きっかけごとのメールの本文の見本。送る側（Worker）が組み立てる文と同じ言い回しにする。 */
const EVENT_MAIL_BODIES: Record<string, string> = Object.assign(Object.create(null), {
  booking_created: '新しい予約が入りました',
  broadcast_completed: '「（配信の名前）」の一斉配信が完了しました',
  form_submitted: 'フォーム「（フォームの名前）」に回答がありました',
  ec_order_received: 'ECで注文（注文番号）を受け付けました',
  nen_birthday_coupon_failed: '誕生日クーポンの発行に失敗しました。次の日次処理でやり直します（コード: クーポンコード）',
  common_var_expiry: '共通情報「（共通情報の名前）」の期限が（日数）日後に切れます。期限を延ばすか、代替値を決めてください',
  manual_link_broken: 'マニュアルのリンクが開けなくなっています。マニュアルの対応表で URL を直してください',
})

/** お店の人へ届くメールの件名と本文の見本。決まった文が無いきっかけは、送る側の標準の文で見せる。 */
export function operatorMailPreview(name: string, eventType: string): { subject: string; body: string } {
  const subject = `【運用者へのお知らせ】${name}`
  return { subject, body: EVENT_MAIL_BODIES[eventType] ?? `${subject}\n管理画面で内容を確認してください。` }
}

/** 新しく作るお知らせの届け方。 */
export const DEFAULT_OPERATOR_CHANNELS: readonly string[] = ['dashboard', 'email']

/**
 * 保存ずみの届け方を、いまの届け方に読み替える。店のLINEはメールにし、メールで届けるものは管理画面にも必ず出す。
 * 管理画面だけのお知らせにメールを足さず、ほかの届け方（プッシュ通知）は残す。
 */
export function operatorChannels(saved: readonly string[]): string[] {
  const channels = [...new Set(saved.map((channel) => (channel === 'line' ? 'email' : channel)))]
  return channels.includes('email') && !channels.includes('dashboard') ? ['dashboard', ...channels] : channels
}

/** 自分へのテスト送信の結果。管理画面には必ず出るので、メールだけ届かなかったときに成功とだけ言わない。 */
export function testSendResult(result: { accepted: number; excluded: number; failed: number; pending: number }): { complete: boolean; text: string } {
  if (result.pending > 0) return { complete: false, text: '管理画面には出しました。メールはまだ送れておらず、自動でもう一度送ります。' }
  if (result.accepted === 0) return { complete: false, text: '受け取れる通知方法がありません。管理者に知らせる相手の設定を確認してください。' }
  if (result.excluded + result.failed > 0) return { complete: false, text: '管理画面には出しましたが、メールは届きません。ログインユーザーでメールの登録・確認を行ってください。受信停止の場合は管理者へお問い合わせください。' }
  return { complete: true, text: '自分へのテスト送信を受け付けました。' }
}

/** メールが届かない人を、理由ごとにまとめる。 */
export function groupByMailReason(people: readonly { name: string; emailUnavailableReason?: string | null }[]): { reason: string; names: string[] }[] {
  const groups = new Map<string, string[]>()
  for (const person of people) {
    if (!person.emailUnavailableReason) continue
    groups.set(person.emailUnavailableReason, [...(groups.get(person.emailUnavailableReason) ?? []), person.name])
  }
  return [...groups].map(([reason, names]) => ({ reason, names }))
}
