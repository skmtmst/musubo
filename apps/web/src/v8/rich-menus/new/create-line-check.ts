'use client'

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { api } from '@/lib/api'
import type { Group, PrepublishState } from './create-types'

/** 手順④の「LINEに送れる形か」の確かめ。用意ができたら内容の版ごとに1回だけ自動で行い、返す関数で押し直せる。 */
export function useLineCheck({ group, ready, saveErrors, setChecks, setError }: {
  group: Group | null
  ready: boolean
  saveErrors: ReturnType<typeof useSaveFormErrors>
  setChecks: Dispatch<SetStateAction<PrepublishState | null>>
  setError: (message: string | null) => void
}): { validating: boolean; validateWithLine: () => Promise<void> } {
  const [validating, setValidating] = useState(false)
  const checked = useRef('')

  async function check() {
    if (!group || validating) return
    setValidating(true)
    setError(null)
    try {
      const res = await api.richMenuGroups.validatePublish(group.id)
      if (!res.success) throw new Error(res.error)
      const line = res.data.checks.find((c) => c.key === 'line')
      const self = res.data.checks.find((c) => c.key === 'self')
      setChecks((prev) => prev && {
        ...prev,
        self: self && !self.ok ? { state: 'ng', message: self.message } : prev.self,
        line: { state: line?.ok ? 'ok' : 'ng', message: line?.ok ? 'LINEに送れる形です。' : (line?.message ?? 'LINEに送れない所があります。') },
      })
    } catch (failure) {
      if (!saveErrors.capture(failure)) setError('LINEの検査を通せませんでした。しばらくおいてから、もう一度お試しください。')
    } finally {
      setValidating(false)
    }
  }

  const key = ready && group ? `${group.id}:${group.version}:${group.publishingGeneration}` : ''
  useEffect(() => {
    if (!key || checked.current === key) return
    checked.current = key
    void check()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return { validating, validateWithLine: check }
}
