/** 一覧と詳細で共通の案内。未知の値や内部コードは画面へ出さない。 */
const REASONS: Record<string, string> = {
  media_unknown: '予約サイトを判別できませんでした。予約サイトの転送設定を確認してください。',
  media_signature_failed: '予約サイトから届いたメールと確認できませんでした。差出人を変えずに送る転送を選んでください。続く時は、Gmail でも受け取る手順でつないでください。',
  domain_not_configured: 'メールの受け取り設定ができていません。musuboへお問い合わせください。',
  domain_mismatch: '転送先のメールアドレスが違います。予約サイトの転送設定を確認してください。',
  address_revoked: '以前の取り込みアドレスに届きました。予約サイトの転送先を今のアドレスへ変えてください。',
  address_unknown_or_expired: '取り込みアドレスが無効か、有効期限が切れています。今のアドレスへ転送してください。',
  parser_not_found: 'この予約サイトのメール形式には、まだ対応していません。',
  raw_mail_read_failed: 'メールを読み出せませんでした。時間をおいて確認してください。',
  raw_mail_missing: '保存したメールが見つからず、読み取れませんでした。',
  parse_size_limit: 'メールが大きすぎるため、読み取れませんでした。',
  parse_failed: '予約メールの内容を読み取れませんでした。',
  kind_unknown: '予約・変更・取消のどのメールか判別できませんでした。',
  digest_target_date_missing: '予約件数のお知らせから、対象の日付を読み取れませんでした。',
  digest_count_invalid: '予約件数のお知らせから、件数を読み取れませんでした。',
  reservation_id_missing: '予約番号を読み取れませんでした。',
  reservation_id_not_in_source: '予約番号をメールの中で確認できませんでした。',
  visit_datetime_or_year_missing: '来店の日時（年を含む）を読み取れませんでした。',
  visit_datetime_invalid: '来店の日時が正しくないため、取り込めませんでした。',
  visit_datetime_out_of_range: '来店の日付が取り込める期間（前後2年）を外れています。',
  guest_count_invalid: '人数を読み取れませんでした。1〜100名で確認してください。',
  source_updated_at_missing: '予約が更新された日時を読み取れませんでした。',
  tabelog_booking_url_missing: '食べログの予約確認リンクを読み取れませんでした。',
  tabelog_date_mismatch: '食べログの予約確認リンクとメールの来店日が一致しません。',
  ikyu_reservation_id_mismatch: '一休のメールの件名と本文で、予約番号が一致しません。',
  media_store_mismatch: '店舗番号が違う予約メールが届きました。お店の予約の時は、一休の「つなぎ方を見る」で店舗番号を直してください。',
  media_store_missing: 'どの店舗の予約か確認できませんでした。一休の管理画面で予約内容を確認してください。',
  gmail_forwarding_unreadable: 'Gmail の転送の確認メールを読み取れませんでした。Gmail で確認メールを再送信してください。',
  held_expired: '取り込みを待っている間に期限が切れました。予約サイトで予約内容を確認してください。',
}
const UNKNOWN_REASON = '読めなかった理由を確認できません。予約サイトの管理画面で予約内容を確認してください。'

export function inboundEmailReason(reason: string | null | undefined): string {
  const code = reason?.startsWith('unprocessed:') ? reason.slice('unprocessed:'.length) : reason
  return code && Object.hasOwn(REASONS, code) ? REASONS[code] : UNKNOWN_REASON
}
