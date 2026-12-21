import { expect, it } from 'vitest'
import { inboundEmailReason } from './inbound-email-reason'

it.each([
  ['media_unknown','予約サイトを判別'],
  ['domain_not_configured','受け取り設定'],['domain_mismatch','転送先'],
  ['address_revoked','以前の取り込みアドレス'],['address_unknown_or_expired','有効期限'],
  ['parser_not_found','まだ対応していません'],['raw_mail_read_failed','読み出せません'],
  ['raw_mail_missing','見つからず'],['parse_size_limit','大きすぎる'],['parse_failed','内容を読み取れません'],
  ['kind_unknown','予約・変更・取消'],['digest_target_date_missing','対象の日付'],['digest_count_invalid','件数'],
  ['reservation_id_missing','予約番号'],['reservation_id_not_in_source','メールの中で確認'],
  ['visit_datetime_or_year_missing','年を含む'],['visit_datetime_invalid','日時が正しくない'],
  ['visit_datetime_out_of_range','前後2年'],['guest_count_invalid','1〜100名'],
  ['source_updated_at_missing','更新された日時'],['tabelog_booking_url_missing','予約確認リンク'],
  ['tabelog_date_mismatch','一致しません'],['held_expired','期限が切れました'],
])('%sは取込失敗の理由を説明し、処理待ちの接頭辞でも同じ案内になる',(code,meaning)=>{
  const label=inboundEmailReason(code)
  expect(label).toContain(meaning)
  expect(label).not.toContain(code)
  expect(inboundEmailReason(`unprocessed:${code}`)).toBe(label)
})
it.each([null,undefined,'','__proto__','constructor','unexpected_customer@example.test','unprocessed:future_code'])('未定義の理由%sは値を見せず予約サイトでの確認を案内する',code=>{
  expect(inboundEmailReason(code)).toBe('読めなかった理由を確認できません。予約サイトの管理画面で予約内容を確認してください。')
})
