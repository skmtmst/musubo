import { BASIC_FRIEND_FIELDS } from '@line-crm/shared'
export const HQ_LEGACY_INSERTS = [
  { label: '{店名}', token: '{{account.name}}', help: '送る店の名前' },
  { label: '{店の電話番号}', token: '{{var.store_phone}}', help: '店の共通情報「store_phone」' },
  { label: '{予約ページ}', token: '{{var.reservation_url}}', help: '店の共通情報「reservation_url」' },
  { label: '{友だちの名前}', token: '{{name}}', help: '受け取る友だちの LINE の名前' },
  ...BASIC_FRIEND_FIELDS.map(field => ({ label: `{${field.label}}`, token: `{{field.fixed_${field.key}}}`, help: `決まった欄の${field.label}` })),
] as const
export function canonicalHqInsertText(value: string): string {
  let text = value
  for (const item of HQ_LEGACY_INSERTS) text = text.split(item.label).join(item.token)
  return text.replace(/\{\{\s*([^{}\n]+?)\s*\}\}/g, (_, inner: string) => `{{${inner.trim()}}}`)
}
