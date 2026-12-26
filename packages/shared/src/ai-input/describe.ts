import type { AiChoices } from './check.js'
import type { AiField, AiScreen } from './types.js'

export interface AiFieldGuide { key: string; label: string; required: boolean; format: string; note?: string; options?: readonly string[]; fields?: AiFieldGuide[] }

function formatOf(field: AiField): string {
  switch (field.kind) {
    case 'text': return `文字（${field.max}文字まで${field.multiline ? '・改行できる' : '・1行'}）`
    case 'words': return `文字の並び（${field.max}個まで・1つ${field.maxLength}文字まで）`
    case 'number': return `数（${field.min}〜${field.max}）`
    case 'choice': return 'options から1つ'
    case 'source': return field.many ? 'options の名前の並び' : 'options から1つ'
    case 'date': return '日付 例：2027-01-31'
    case 'dates': return `日付の並び（${field.max}日まで） 例：["2027-01-31"]`
    case 'time': return '時刻 例：09:30'
    case 'datetime': return '日本時間の日時 例：2027-01-31T18:00'
    case 'list': return `fields の組の並び（${field.min ?? 1}〜${field.max}個）`
  }
}

function guideFor(field: AiField, choices: AiChoices): AiFieldGuide {
  const options = field.kind === 'choice' ? field.options : field.kind === 'source' ? choices[field.source] ?? [] : undefined
  return {
    key: field.key, label: field.label, required: field.required === true, format: formatOf(field),
    ...(field.note ? { note: field.note } : {}),
    ...(options ? { options } : {}),
    ...(field.kind === 'list' ? { fields: field.fields.map((child) => guideFor(child, choices)) } : {}),
  }
}

/** AI へ渡す、1つの画面の欄の説明。 */
export function describeAiScreen(screen: AiScreen, choices: AiChoices): { screen: string; title: string; purpose: string; fields: AiFieldGuide[] } {
  return { screen: screen.key, title: screen.title, purpose: screen.purpose, fields: screen.fields.map((field) => guideFor(field, choices)) }
}
