'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api, type FriendAddRule, type FriendAddRuleOptions } from '@/lib/api'
import { useFeatureAccess } from '@/lib/use-feature-access'
import { ENTRY_KINDS } from './entry-rules'

export type EntryRulesState = 'loading' | 'ready' | 'error' | 'forbidden' | 'disabled'
const EMPTY_OPTIONS: FriendAddRuleOptions = { routes: [], scenarios: [], tags: [], folders: [] }

type RuleData = { rules: FriendAddRule[]; options: FriendAddRuleOptions }
const NO_DATA: RuleData = { rules: [], options: EMPTY_OPTIONS }
/** data は読めた時だけ入る。失敗を「決まりが0件」と取り違えないため、空の一覧にしない。 */
type Loaded = { key: string; state: EntryRulesState; data?: RuleData }

/** はじめての人・戻ってきた人の決まりを、下書きと停止中も含めて全部読む。1件でも読めなければ、一部だけを全部のように見せない。 */
export function useEntryRules(accountId: string | null | undefined) {
  const allowed = useFeatureAccess('friendAdd', 'view')
  const key = accountId ?? ''
  const [loaded, setLoaded] = useState<Loaded>({ key: '', state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const generation = useRef(0)

  useEffect(() => {
    if (!key || !allowed) return
    const current = ++generation.current
    // 変更のあとの読み直しでは、読み終わるまで前の内容を出しておく。
    setLoaded((value) => value.key === key && value.state === 'ready' ? value : { key, state: 'loading' })
    const loadKind = async (kind: (typeof ENTRY_KINDS)[number]) => {
      const rules: FriendAddRule[] = []
      let options = EMPTY_OPTIONS
      let cursor: string | undefined
      do {
        const response = await api.friendAddRules.list(key, kind, { limit: 100, cursor, suppressFeatureDisabledEvent: true })
        if (!response.success) throw new Error(response.error)
        rules.push(...response.data.items)
        options = response.data.options
        cursor = response.data.nextCursor ?? undefined
      } while (cursor)
      return { rules, options }
    }
    void Promise.all(ENTRY_KINDS.map(loadKind)).then(([first, returning]) => {
      if (generation.current !== current) return
      setLoaded({ key, state: 'ready', data: { rules: [...first.rules, ...returning.rules], options: first.options } })
    }).catch((error: unknown) => {
      if (generation.current !== current) return
      const state: EntryRulesState = error instanceof ApiError && error.status === 403
        ? error.code === 'FEATURE_DISABLED' ? 'disabled' : 'forbidden' : 'error'
      setLoaded({ key, state })
    })
    return () => { generation.current += 1 }
  }, [key, allowed, attempt])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])
  const state: EntryRulesState = !allowed ? 'forbidden' : loaded.key === key ? loaded.state : 'loading'
  const data = state === 'ready' && loaded.data ? loaded.data : NO_DATA
  return { ...data, state, reload }
}
