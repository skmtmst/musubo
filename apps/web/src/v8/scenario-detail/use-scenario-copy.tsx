'use client'

import { isConflictResponse } from '@/components/shared/save-conflict'

import type { ScenarioConfirmation } from '@/lib/api/types/scenarios'

import { describeDuplicateFailure, duplicatedMessage, requestDuplicate } from '@/components/shared/duplicate-request'
import { useListNavigationRouter as useRouter } from '@/components/shared/list-navigation'
import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { notifyToast } from '@/components/shared/toast'
import { api } from '@/lib/api'
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { ScenarioWithSteps } from './detail-model'

export function useScenarioCopy({
  scenario, duplicating, setDuplicating, setDuplicateError,
  saveErrors, id, setDuplicateOpen, deletingScenario,
  setDeletingScenario, setDeleteScenarioError, deleteConfirmation, deleteConfirmationValid, refreshDeleteConfirmation, setDeleteScenarioOpen, router,
}: {
  scenario: ScenarioWithSteps | null
  duplicating: boolean
  setDuplicating: Dispatch<SetStateAction<boolean>>
  setDuplicateError: Dispatch<SetStateAction<string>>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  id: string
  setDuplicateOpen: Dispatch<SetStateAction<boolean>>
  deletingScenario: boolean
  deleteConfirmation: ScenarioConfirmation | null
  deleteConfirmationValid: () => boolean
  refreshDeleteConfirmation: () => Promise<void>
  setDeletingScenario: Dispatch<SetStateAction<boolean>>
  setDeleteScenarioError: Dispatch<SetStateAction<string>>
  setDeleteScenarioOpen: Dispatch<SetStateAction<boolean>>
  router: ReturnType<typeof useRouter>
}) {
  const mounted = useRef(true)
  const scope = useRef({ id, accountId: scenario?.lineAccountId ?? null, generation: 0 })
  if (scope.current.id !== id || (scope.current.accountId !== null && (scenario?.lineAccountId ?? null) !== null && scope.current.accountId !== (scenario?.lineAccountId ?? null))) {
    scope.current = { id, accountId: scenario?.lineAccountId ?? null, generation: scope.current.generation + 1 }
  } else if (scope.current.accountId === null && scenario?.lineAccountId) {
    scope.current.accountId = scenario.lineAccountId
  }
  const prevIdRef = useRef(id)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (prevIdRef.current === id) return
    prevIdRef.current = id
    setDuplicating(false)
    setDeletingScenario(false)
  }, [id, setDuplicating, setDeletingScenario])

  const handleDuplicate = async (name?: string) => {
    if (!scenario || duplicating) return
    const targetId = id
    const targetGeneration = scope.current.generation
    const sameScope = () => mounted.current && scope.current.id === targetId && scope.current.generation === targetGeneration
    setDuplicating(true)
    setDuplicateError('')
    const copyName = (name?.trim() || `${scenario.name} のコピー`)
    try {
      const { folderCleared } = await requestDuplicate(`scenario:${targetId}:${copyName}`, (key) => api.scenarios.duplicate(targetId, copyName, key))
      if (!sameScope()) return
      setDuplicateOpen(false)
      /*  ③：複製はその場にとどまり、下書きで作ったことをトーストで知らせる。コピーは一覧に下書きで並ぶ。 */
      notifyToast(duplicatedMessage(copyName === `${scenario.name} のコピー` ? `「${scenario.name}」のコピーを下書きで作りました` : `「${copyName}」を下書きで作りました`, folderCleared))
    } catch (e) {
      if (!sameScope()) return
      // 窓と入力した名前を残す。同じ名前でもう一度押すと、作れていた時はそのコピーが返り、2つにならない。
      setDuplicateError(describeDuplicateFailure(e, `「${copyName}」`))
    } finally {
      if (sameScope()) setDuplicating(false)
    }
  }

  const handleDeleteScenario = async () => {
    if (!scenario || deletingScenario || !deleteConfirmation || !deleteConfirmationValid()) return
    const targetId = id
    const targetGeneration = scope.current.generation
    const sameScope = () => mounted.current && scope.current.id === targetId && scope.current.generation === targetGeneration
    setDeletingScenario(true)
    setDeleteScenarioError('')
    try {
      if (!deleteConfirmationValid()) return
      const res = await api.scenarios.delete(targetId, deleteConfirmation)
      if (!sameScope()) return
      if (!res.success) throw new Error(res.error)
      setDeleteScenarioOpen(false)
      router.push('/scenarios')
    } catch (saveFailure) {
      if (!sameScope()) return
      if (isConflictResponse(saveFailure) && saveFailure.code === 'scenario_confirmation_conflict') {
        await refreshDeleteConfirmation()
        if (!sameScope()) return
        setDeleteScenarioError('確認した内容が変わりました。もう一度確認してください。')
        return
      }
      const fieldFailure = saveErrors.capture(saveFailure)

      { if (!fieldFailure)
      setDeleteScenarioError('このシナリオを削除できませんでした。状態を読み直してから、もう一度お試しください。') }
    } finally {
      if (sameScope()) setDeletingScenario(false)
    }
  }

  return { saveErrors, handleDuplicate, handleDeleteScenario }
}
