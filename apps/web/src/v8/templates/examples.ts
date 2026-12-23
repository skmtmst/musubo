/*
 * 店の業種に合う文面見本と、従来の共通の見本。
 * 口は保存・送信をしない。見本を押すと、メッセージを作る画面に名前と本文を入れて開く（保存は利用者が押す）。
 */
import { ACCOUNT_STYLES } from '@line-crm/shared'
import { methods1 as styleApi } from '@/lib/api/helpers/style-methods-1'
import { fetchApi } from '@/lib/api'

export type TemplateExample = {
  id: string
  name: string
  body: string
  source?: 'style' | 'common'
  preparation?: string
}

/** 口の返事から、形の合う見本だけを取り出す（合わないものは黙って捨てる）。 */
export function pickTemplateExamples(value: unknown): TemplateExample[] {
  if (!value || typeof value !== 'object') return []
  const data = (value as { success?: unknown; data?: unknown }).data
  if ((value as { success?: unknown }).success !== true || !Array.isArray(data)) return []
  return data.flatMap((item): TemplateExample[] => {
    if (!item || typeof item !== 'object') return []
    const { id, name, body } = item as Record<string, unknown>
    if (typeof id !== 'string' || typeof name !== 'string' || typeof body !== 'string') return []
    if (!id.trim() || !name.trim()) return []
    return [{ id, name, body }]
  })
}

async function loadCommonExamples(): Promise<TemplateExample[]> {
  const response = await fetchApi<unknown>('/api/templates/examples')
  if (!response || typeof response !== 'object' || (response as { success?: unknown }).success !== true || !Array.isArray((response as { data?: unknown }).data)) throw new Error('見本の応答を確認できません')
  const data = (response as { data: unknown[] }).data
  const examples = pickTemplateExamples(response)
  if (data.length > 0 && examples.length === 0) throw new Error('見本の内容を確認できません')
  return examples
}

/** 店が保存した業種を使い、業種別のカタログの後に従来の4件を並べる。 */
export async function loadTemplateExamples(accountId?: string | null): Promise<TemplateExample[]> {
  if (!accountId) return loadCommonExamples()
  const state = await styleApi.get(accountId)
  if (!state.success || !ACCOUNT_STYLES.includes(state.data?.style)) throw new Error('店のスタイルを確認できません')
  const response = await styleApi.templateSamples(accountId, state.data.style)
  if (!response.success || response.data?.style !== state.data.style || !Array.isArray(response.data?.items)) throw new Error('業種別の見本を確認できません')
  const industry = response.data.items.map((value): TemplateExample => {
    if (!value || typeof value !== 'object') throw new Error('見本の内容を確認できません')
    const { key, name, text, preparation } = value as Record<string, unknown>
    if (typeof key !== 'string' || !key.trim() || typeof name !== 'string' || !name.trim() || typeof text !== 'string' || !text.trim()) throw new Error('見本の内容を確認できません')
    return { id: `style-sample:${state.data.style}:${key}`, name, body: text, source: 'style', preparation: typeof preparation === 'string' ? preparation : undefined }
  })
  return [...industry, ...(await loadCommonExamples()).map(item => ({ ...item, source: 'common' as const }))]
}

/** 見本から作るときの行き先（メッセージを作る画面。`?example=` で見本の番号を渡す）。 */
export function exampleHref(example: Pick<TemplateExample, 'id'>): string {
  return `/templates/edit?example=${encodeURIComponent(example.id)}`
}
