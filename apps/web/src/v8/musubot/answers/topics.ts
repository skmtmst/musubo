import type { QuestionAnswer } from './answer-types'

/** 言葉だけでは決まらない時に、「何の話ですか？」と聞いて選んでもらうまとまり。 */
export interface Topic {
  label: string
  features: readonly string[]
}

export const TOPICS: readonly Topic[] = [
  { label: '予約・席', features: ['予約管理', '予約設定', 'イベント予約', '自分の勤務', '営業時間', '予約台帳', '座席・卓管理', '予約枠・休業日', 'メニュー管理', 'デリバリー受注', 'Googleビジネス'] },
  { label: 'お知らせ・配信', features: ['一斉配信', 'シナリオ配信', 'リマインダ', '友だち追加時', 'LINE来店フォロー', 'LINE通知', 'ウェビナー', 'NEN配信', 'テンプレート', 'オートメーション', '共通アクション', '運用状態', '統括：一括配信', '統括：テンプレート'] },
  { label: '会話・返信', features: ['受信箱', '自動応答', 'AI返信', '通知', 'スマホ版', '統括：共有メール', '統括：対応が要るもの'] },
  { label: '友だち・タグ', features: ['友だち', 'タグ', '友だち追加URL', '会員', 'マイペット', '健康日記', '投稿', 'プール管理', '統括：タグ'] },
  { label: 'クーポン・スタンプ', features: ['クーポン', '来店スタンプ', 'マイル', '統括：クーポン'] },
  { label: 'メニュー・フォーム', features: ['リッチメニュー', '回答フォーム', '共通情報', '登録メディア一覧', '統括：リッチメニュー', '統括：回答フォーム', '統括：バナー生成', '統括：登録メディア一覧'] },
  { label: '売上・数字', features: ['ダッシュボード', '分析', 'コンバージョン', '成果とアフィリエイト', 'EC連携', '統括：比較・分析'] },
  { label: 'ログイン・スタッフ', features: ['ログイン', 'ユーザー管理', '統括：メンバー'] },
  { label: '設定・料金', features: ['機能設定', 'はじめの設定', 'LINEアカウント', '外部連携', '困った時の共通', 'お問い合わせ', '統括：アカウント', '統括：統括の情報', '統括：請求'] },
]

/** そのまとまりに入る回答か。 */
export function isAbout(topic: Topic, row: QuestionAnswer): boolean {
  return topic.features.includes(row.feature)
}
