import { api, eventsApi, ApiError } from '@/lib/api'
import { invalidateApiReads } from '@/lib/api/transport/read-cache'
import { isListResult } from '@/components/shared/list-result'

/*
  任意機能（友だち情報・対応マーク・共通情報）の参照一覧。
  そのaccountで機能がオフならAPIは403を返す。差し込み口は補助なので
  「空」と同じ扱いにする。機能オフ以外の失敗はキャッシュへ残さず投げ直す。
*/
const FEATURE_DISABLED_RESULT = { success: false as const, error: 'feature_disabled' }
const emptyWhenFeatureDisabled = (error: unknown): { success: false; error: string } => {
  if (error instanceof ApiError && error.code === 'FEATURE_DISABLED') return FEATURE_DISABLED_RESULT
  throw error
}

type CacheEntry = {
  expiresAt: number
  promise: Promise<unknown>
}

/** `{ success: false }` の返事・空の返事は失敗として覚えない。 */
const keepUnlessFailure = (value: unknown) =>
  value != null && !(typeof value === 'object' && 'success' in value && (value as { success: unknown }).success !== true)

/* 一覧ではない取得（シナリオ1件・数）は、成功の印と中身がある時だけ覚える。 */
const keepSuccessResult = (value: unknown) =>
  typeof value === 'object' && value !== null && (value as { success?: unknown }).success === true && (value as { data?: unknown }).data != null

/**
 * シナリオ編集で何度も開く窓が、同じ選択肢一覧を毎回取り直さないためのキャッシュ。
 * 失敗した応答（例外・失敗の返事・形の違う返事）は残さず、次に窓を開いたとき再試行できるようにする。
 */
export class ScenarioReferenceCache {
  private readonly entries = new Map<string, CacheEntry>()

  constructor(
    private readonly ttlMs = 60_000,
    private readonly now: () => number = Date.now,
    private readonly keep: (value: unknown) => boolean = keepUnlessFailure,
  ) {}

  load<T>(key: string, loader: () => Promise<T>, keep: (value: unknown) => boolean = this.keep): Promise<T> {
    const cached = this.entries.get(key)
    if (cached && cached.expiresAt > this.now()) return cached.promise as Promise<T>

    const forget = () => { if (this.entries.get(key)?.promise === promise) this.entries.delete(key) }
    const promise: Promise<T> = loader().then((value) => {
      if (!keep(value)) forget()
      return value
    }, (error) => {
      forget()
      throw error
    })
    this.entries.set(key, { expiresAt: this.now() + this.ttlMs, promise })
    return promise
  }

  delete(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

const cache = new ScenarioReferenceCache(60_000, Date.now, keepSuccessResult)
const scopeKey = (accountId?: string | null) => accountId || 'visible'

/** 選ぶ候補の一覧を取る道（共通の GET の覚えを捨てる単位）。 */
const LOOKUP_PATHS = ['/api/tags', '/api/templates', '/api/scenarios', '/api/reminders', '/api/friend-fields', '/api/support-marks', '/api/common-vars', '/api/events/admin/events']

/** 選ぶ候補の一覧の鍵。「もう一度読み込む」で、この店の分を捨てて取り直す。 */
const lookupKeys = (accountId?: string | null) => [
  `tags:${scopeKey(accountId)}`, `templates:${scopeKey(accountId)}`, `scenarios:${scopeKey(accountId)}`,
  `reminders:${scopeKey(accountId)}`, `events:${scopeKey(accountId)}`,
  ...(accountId ? [`friend-fields:${accountId}`, `support-marks-with-archived:${accountId}`, `common-vars:${accountId}`] : []),
]

export const scenarioReferenceData = {
  /** 覚えている候補と取得中の通信を捨てる。次の読み込みは必ず新しく取りに行く。 */
  forgetLookups: (accountId?: string | null) => {
    for (const key of lookupKeys(accountId)) cache.delete(key)
    /* 共通の GET が持つ取得中の便と短い再利用も捨てる。押した後の取得は必ず新しい通信になり、遅れて届いた古い返事は覚え直されない。 */
    for (const path of LOOKUP_PATHS) invalidateApiReads(path)
  },
  scenario: (id: string, fresh = false) => {
    const key = `scenario:${id}`
    if (fresh) cache.delete(key)
    return cache.load(key, () => api.scenarios.get(id))
  },
  stats: (id: string, fresh = false) => {
    const key = `scenario-stats:${id}`
    if (fresh) cache.delete(key)
    return cache.load(key, () => api.scenarios.stats(id))
  },
  invalidateScenario: (id: string) => {
    cache.delete(`scenario:${id}`)
    cache.delete(`scenario-stats:${id}`)
  },
  /*
   * R23 横展開: タグ・テンプレートの候補は今のアカウントだけ。
   * 引数を無視して共通鍵で取ると、別アカウントの同名タグが混ざる。
   * アカウントごとに鍵を分け、取得にも渡す。未指定は従来どおり全体。
   */
  /*
   * R23 横展開: タグ・テンプレートの候補は今のアカウントだけ。
   * 引数を無視して共通鍵で取ると、別アカウントの同名タグが混ざる。
   * アカウントごとに鍵を分け、取得にも渡す。未指定は従来どおり全体。
   */
  tags: (accountId?: string | null) =>
    cache.load(`tags:${scopeKey(accountId)}`, () =>
      api.tags.list(accountId ? { accountId } : undefined), isListResult),
  templates: (accountId?: string | null) =>
    cache.load(`templates:${scopeKey(accountId)}`, () =>
      api.templates.list(undefined, accountId ?? undefined), isListResult),
  friendFields: (accountId: string) =>
    cache.load(`friend-fields:${accountId}`, () =>
      api.friendFields.list(accountId, undefined, { suppressFeatureDisabledEvent: true }).catch(emptyWhenFeatureDisabled), isListResult),
  supportMarks: (accountId: string) =>
    /* 保管中も読む。保管中のマークを選んだ処理を「見つからない」と言わないため。新しく選ぶ候補には出さない。 */
    cache.load(`support-marks-with-archived:${accountId}`, () =>
      api.supportMarks.list(accountId, { suppressFeatureDisabledEvent: true, includeArchived: true }).catch(emptyWhenFeatureDisabled), isListResult),
  scenarios: (accountId?: string | null) =>
    cache.load(`scenarios:${scopeKey(accountId)}`, () =>
      api.scenarios.list({ ...(accountId ? { accountId } : {}), limit: 200 }), isListResult),
  commonVars: (accountId: string) =>
    cache.load(`common-vars:${accountId}`, () =>
      api.commonVars.list(accountId, undefined, { suppressFeatureDisabledEvent: true }).catch(emptyWhenFeatureDisabled), isListResult),
  /*
   * R245: テンプレート・リマインダ・イベント予約の対象指定は、アカウントで
   * 絞った候補から名前で選ぶ。IDの直入力では運用者が選べない。
   * タグ・テンプレートと同じく鍵をアカウントごとに分ける（R23 横展開）。
   */
  reminders: (accountId?: string | null) =>
    cache.load(`reminders:${scopeKey(accountId)}`, () =>
      api.reminders.list(accountId ? { accountId } : undefined), isListResult),
  events: (accountId?: string | null) =>
    cache.load(`events:${scopeKey(accountId)}`, async () => {
      if (!accountId) return { success: false as const, error: 'account_required' }
      const res = await eventsApi.listEvents(accountId, { limit: 200 })
      return { success: true as const, data: res.items }
    }, isListResult),
}
