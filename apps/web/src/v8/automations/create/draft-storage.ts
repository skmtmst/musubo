import type { RestaurantFollowupManagement } from '@line-crm/shared'


/**
 * 作成中の下書きIDをブラウザに控えるための保存処理。
 *
 * 控えは同一店舗での「再開の案内」にのみ使い、新規作成時に自動でIDだけ復元しない
 * （空の初期フォームで既存の下書きを上書きするのを防ぐため）。
 *
 *   - 新規作成（`/automations/new`）…… 必ず新しい下書きを作る
 *   - 再開（`/automations/new?draft=<番号>`）…… 番号と中身・版を
 *     一緒に読み込み、読み終わるまで保存できない
 *
 * 保存に成功したらURLへ番号を載せ、再読込や戻る操作でも同じ下書きの中身ごと戻れるようにする。
 */
export const DRAFT_STORAGE_KEY = 'lh-automation-new-draft-v1'

export interface StoredDraft {
  followupManagement?:RestaurantFollowupManagement
  id: string
  draftVersionId: string
}

export type StoredDrafts = Record<string, StoredDraft>

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const isSafeAccountKey = (key: unknown): key is string =>
  typeof key === 'string' && key.trim() !== '' && !FORBIDDEN_KEYS.has(key)

export const isStoredDraft = (value: unknown): value is StoredDraft => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const draft = value as Partial<StoredDraft>
  return typeof draft.id === 'string' && draft.id.trim() !== ''
    && typeof draft.draftVersionId === 'string' && draft.draftVersionId.trim() !== ''
}

export const readStoredDrafts = (): StoredDrafts => {
  try {
    const raw = sessionStorage.getItem(DRAFT_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    // 以前の1店舗分だけの控えも読み、次の保存で店舗別の形へ移す。
    const legacy = parsed as Partial<StoredDraft> & { accountId?: unknown }
    const legacyAccountId = legacy.accountId
    if (isSafeAccountKey(legacyAccountId) && isStoredDraft(legacy)) {
      return { [legacyAccountId]: { id: legacy.id, draftVersionId: legacy.draftVersionId } }
    }

    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, StoredDraft] => isSafeAccountKey(entry[0]) && isStoredDraft(entry[1]),
      ),
    )
  } catch {
    return {}
  }
}

export const readStoredDraft = (accountId: string): StoredDraft | null => {
  if (!isSafeAccountKey(accountId)) return null
  const drafts = readStoredDrafts()
  return Object.prototype.hasOwnProperty.call(drafts, accountId) ? drafts[accountId] : null
}

export const writeStoredDraft = (accountId: string, draft: StoredDraft): void => {
  if (!isSafeAccountKey(accountId) || !isStoredDraft(draft)) return
  try {
    sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify({
      ...readStoredDrafts(),
      [accountId]: draft,
    }))
  } catch {
    // 控えが書けなくても保存自体は続ける。次は作り直しになるだけ。
  }
}

export const clearStoredDraft = (accountId: string): void => {
  if (!isSafeAccountKey(accountId)) return
  try {
    const drafts = readStoredDrafts()
    delete drafts[accountId]
    if (Object.keys(drafts).length === 0) sessionStorage.removeItem(DRAFT_STORAGE_KEY)
    else sessionStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(drafts))
  } catch {
    // 消せなくても害はない。
  }
}
