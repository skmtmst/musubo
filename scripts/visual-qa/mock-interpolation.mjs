/*
 * 差し込みの候補（GET /api/interpolation/candidates）の見本。
 * 形は本物の口（apps/worker/src/features/interpolation/candidates.ts）と同じ InterpolationCandidatesResponse。
 * 値は固定の見本だけで、お客さまの実値は返さない。
 */
import { INTERPOLATION_SURFACES, RECIPIENT_RESERVATION_KEYS } from '../../packages/shared/dist/interpolation-catalog.js'
import { isPerRecipientInterpolation } from '../../packages/shared/dist/interpolation.js'

// 本物の口で本人ごとの値まで解決できる送り先。ほかは「接続準備中」で選べない。
const RECIPIENT_RESOLVED_SURFACES = ['chat', 'chat_schedule', 'mobile_chat', 'broadcast', 'template', 'scenario_first_step', 'scenario_step', 'auto_reply', 'reminder', 'restaurant_followup']
const RESERVATION_LABELS = { reservation_datetime: '予約の日時', course_name: '予約のメニュー（コース）', menu_name: '予約のメニュー', staff_name: '予約の担当者', guest_count: '予約の人数', meet_url: 'オンライン相談のURL' }
const DATE_FORMATS = [
  ['md_w', '月日と曜日', '1月1日(金)'], ['ymd_w', '年月日と曜日', '2027年1月1日(金)'],
  ['md', '月日', '1月1日'], ['ymd', '年月日', '2027年1月1日'], ['slash_md_w', '月日と曜日（スラッシュ）', '1/1(金)'],
  ['slash_ymd_w', '年月日と曜日（スラッシュ）', '2027/1/1(金)'], ['slash_md', '月日（スラッシュ）', '1/1'], ['slash_ymd', '年月日（スラッシュ）', '2027/1/1'],
]
const FIELD_TYPE = { multi_select: 'multi_select', number: 'number', date: 'date', datetime: 'datetime', url: 'url', image: 'attachment', pdf: 'attachment' }

/** 本物の口と同じ確かめ（店・入力欄・媒体が無ければ 400）をして、候補を返す。 */
export function interpolationCandidatesRead(method, pathname, query, { friendFields, commonVars }) {
  if (method !== 'GET' || pathname !== '/api/interpolation/candidates') return null
  const accountId = query.get('accountId')?.trim()
  const surface = query.get('surface')
  const media = query.get('media')
  if (!accountId || !INTERPOLATION_SURFACES.includes(surface) || !['line', 'email', 'instagram'].includes(media ?? '')) {
    return { status: 400, body: { success: false, error: '店・入力欄・媒体を指定してください' } }
  }
  const hq = surface.startsWith('hq_')
  const targetAccountIds = [...new Set(query.getAll('targetAccountIds').length ? query.getAll('targetAccountIds') : [accountId])]
  if (!hq && targetAccountIds.some(id => id !== accountId)) {
    return { status: 409, body: { success: false, error: '配る先ごとの項目の対応付けが必要です', code: 'INTERPOLATION_MAPPING_REQUIRED' } }
  }
  const connected = hq || RECIPIENT_RESOLVED_SURFACES.includes(surface)
  const candidates = []
  const add = (candidate) => {
    const pending = !connected && candidate.disabledReason === null ? { code: 'resolver_pending', message: 'この送信経路への接続を準備しています' } : candidate.disabledReason
    candidates.push({ ...candidate, perRecipient: isPerRecipientInterpolation(candidate.token.slice(2, -2).trim()), disabledReason: media === 'line' ? pending : { code: 'unsupported_media', message: 'この媒体の本人対応と差し込み送信にはまだ対応していません' } })
  }
  const builtin = (key, label, category, type, example) => add({ id: `${accountId}:builtin:${key}`, token: `{{${key}}}`, label, category, type, source: { kind: 'builtin', accountId }, disabledReason: null, example })
  builtin('name', 'LINEの表示名', 'name', 'text', '見本のお客さま')
  builtin('account.name', '店名', 'store', 'text', '見本の店')
  builtin('liff_id', 'LIFF ID', 'store', 'text', '見本のLIFF ID')
  for (const key of RECIPIENT_RESERVATION_KEYS) {
    add({
      id: `${accountId}:reservation:${key}`, token: `{{reservation.${key}}}`, label: RESERVATION_LABELS[key], category: 'reservation',
      type: key === 'guest_count' ? 'number' : key === 'meet_url' ? 'url' : key === 'reservation_datetime' ? 'datetime' : 'text',
      source: { kind: 'reservation', accountId },
      example: key === 'guest_count' ? '2' : key === 'reservation_datetime' ? '2027年1月1日 10:00' : key === 'meet_url' ? 'https://meet.google.com/sample-only' : '見本の予約情報',
      disabledReason: RECIPIENT_RESOLVED_SURFACES.includes(surface) ? null : { code: 'resolver_pending', message: 'この送信経路の予約差し込みは接続準備中です' },
    })
  }
  if (surface !== 'reminder') for (const [format, label, example] of DATE_FORMATS) builtin(`date:${format}`, `配信日：${label}`, 'date', 'date', example)
  else builtin('date', '予約の日時', 'reservation', 'datetime', '2027年1月1日 10:00')
  for (const field of friendFields) {
    const type = FIELD_TYPE[field.type] ?? 'text'
    add({
      id: `${accountId}:field:${field.id}`, token: `{{field.${field.fieldKey}}}`, label: field.name, category: 'friend_field', type,
      source: { kind: 'friend_field', accountId, definitionId: field.id },
      disabledReason: type === 'attachment' ? { code: 'attachment_only', message: '画像・PDFは文字に差し込めません。添付として送ってください' } : null,
      example: type === 'attachment' ? null : '見本の情報',
    })
  }
  for (const variable of commonVars.filter(row => row.lineAccountId === accountId)) {
    const type = variable.type === 'image' ? 'attachment' : ['url', 'number', 'date', 'datetime'].includes(variable.type) ? variable.type : 'text'
    add({
      id: `${accountId}:var:${variable.id}`, token: `{{var.${variable.varKey}}}`, label: variable.name, category: 'common_var', type,
      source: { kind: 'common_var', accountId, definitionId: variable.id },
      example: type === 'attachment' ? null : '見本の共通情報',
      disabledReason: type === 'attachment' ? { code: 'attachment_only', message: '画像は文字に差し込めません' } : null,
    })
  }
  return { status: 200, body: { success: true, data: { accountId, surface, media, targetAccountIds, candidates, capabilities: { dateOffset: true, daysUntil: true } } } }
}
