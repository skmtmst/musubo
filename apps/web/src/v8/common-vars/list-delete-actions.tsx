'use client'

import { useSaveFormErrors } from '@/components/shared/save-form-errors'
import { api,type CommonVarReplacementCandidate,type CommonVarReplacementImpact } from '@/lib/api'
import type { CommonVar,CommonVarDeleteImpact } from '@line-crm/shared'
import type { Dispatch,RefObject,SetStateAction } from 'react'
import { MAX_BATCH_DELETE_COUNT } from './list-model'
import { reasonRequirement, validNonNegInt } from './model'
import { formatNumber } from '@/lib/format'
import type { BulkRunner } from '@/components/shared/bulk-runner'
import { notifyToast } from '@/components/shared/toast'
import { BULK_CHANGED_NOTICE, BULK_MISSING_REASON } from '@/components/shared/bulk-scope'

type OpenCommonVarDeleteContext = {
  deleteRequestRef: RefObject<{ accountId: string | null; itemId: string | null; generation: number; }>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  selectedAccountId: string | null
  setDeleteChoice: Dispatch<SetStateAction<"stop" | "replace">>
  setDeleteError: Dispatch<SetStateAction<string>>
  setDeleteImpact: Dispatch<SetStateAction<CommonVarDeleteImpact | null>>
  setDeletePhase: Dispatch<SetStateAction<"loading" | "idle" | "ready" | "error">>
  setDeleteReason: Dispatch<SetStateAction<string>>
  setDeleteTarget: Dispatch<SetStateAction<CommonVar | null>>
  setReplacementCandidates: Dispatch<SetStateAction<CommonVarReplacementCandidate[]>>
  setReplacementId: Dispatch<SetStateAction<string>>
  setReplacementImpact: Dispatch<SetStateAction<CommonVarReplacementImpact | null>>
  setReplacementPhase: Dispatch<SetStateAction<"loading" | "idle" | "ready" | "error">>
  setTypedKey: Dispatch<SetStateAction<string>>
  setUsageExpanded: Dispatch<SetStateAction<boolean>>
}

export async function openCommonVarDelete({ deleteRequestRef, saveErrors, selectedAccountId, setDeleteChoice, setDeleteError, setDeleteImpact, setDeletePhase, setDeleteReason, setDeleteTarget, setReplacementCandidates, setReplacementId, setReplacementImpact, setReplacementPhase, setTypedKey, setUsageExpanded }: OpenCommonVarDeleteContext, item: CommonVar) {
    setDeleteTarget(item)
    setTypedKey('')
    setDeleteReason('')
    setDeleteError('')
    setDeleteImpact(null)
    setDeletePhase('loading')
    setDeleteChoice('replace')
    setUsageExpanded(false)
    setReplacementCandidates([])
    setReplacementId('')
    setReplacementImpact(null)
    setReplacementPhase('loading')
    if (!selectedAccountId) {
      setDeletePhase('error')
      setReplacementPhase('error')
      return
    }
    /*
     * 遅れて返った別の共通情報の結果を映さない。Aを読み込み中に窓を
     * 閉じてBを開くと、あとから返るAの結果がBの窓に出る。
     */
    const request = {
      accountId: selectedAccountId,
      itemId: item.id,
      generation: deleteRequestRef.current.generation + 1,
    }
    deleteRequestRef.current = request
    const isCurrentRequest = () =>
      deleteRequestRef.current.accountId === request.accountId &&
      deleteRequestRef.current.itemId === request.itemId &&
      deleteRequestRef.current.generation === request.generation
    const [impactResult, candidatesResult] = await Promise.allSettled([
      api.commonVars.deleteImpact(request.itemId, request.accountId),
      api.commonVars.replacementCandidates(request.itemId, request.accountId),
    ])
    if (!isCurrentRequest()) return
    const impact = impactResult.status === 'fulfilled' && impactResult.value?.success ? impactResult.value.data : null
    if (!impact || !impact.variable || typeof impact.variable.varKey !== 'string' || !Array.isArray(impact.items) || impact.items.some((item) => !item || typeof item !== 'object') || !Array.isArray(impact.unavailableReferences) || typeof impact.canDelete !== 'boolean' || !Number.isInteger(impact.total) || impact.total < 0 || !Number.isInteger(impact.blockingTotal) || impact.blockingTotal < 0) {
      setDeletePhase('error')
      setReplacementPhase('error')
      return
    }
    setDeleteImpact(impact)
    setDeletePhase('ready')
    const candidates = candidatesResult.status === 'fulfilled' && candidatesResult.value?.success ? candidatesResult.value.data?.candidates : null
    if (!Array.isArray(candidates) || candidates.some((candidate) => !candidate || typeof candidate.id !== 'string' || typeof candidate.name !== 'string' || typeof candidate.varKey !== 'string')) {
      setReplacementPhase('error')
      return
    }
    setReplacementCandidates(candidates)
    const first = candidates[0]
    if (!first) {
      setReplacementPhase('ready')
      return
    }
    setReplacementId(first.id)
    try {
      const preview = await api.commonVars.replacementImpact(request.itemId, request.accountId, first.id)
      if (!isCurrentRequest()) return
      if (!preview.success) throw new Error('replacement_impact_failed')
      setReplacementImpact(preview.data)
      setReplacementPhase('ready')
    } catch (saveFailure) {
      if (!isCurrentRequest()) return
      saveErrors.capture(saveFailure)
      setReplacementPhase('error')
    }
  }

type PrepareCommonVarRemovalContext = {
  batchRequestRef: RefObject<{ accountId: string | null; generation: number; }>
  runner: BulkRunner<CommonVar>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  selected: Set<string>
  selectedAccountId: string | null
  setBatchReason: Dispatch<SetStateAction<string>>
  setDeleteBatchError: Dispatch<SetStateAction<string>>
  setDeleteTargets: Dispatch<SetStateAction<CommonVar[]>>
  setError: Dispatch<SetStateAction<string>>
}

export async function prepareCommonVarRemoval({ batchRequestRef, runner, saveErrors, selected, selectedAccountId, setBatchReason, setDeleteBatchError, setDeleteTargets, setError }: PrepareCommonVarRemovalContext) {
    if (selected.size === 0 || !selectedAccountId || runner.blocked) return
    /* 使用先を確かめている間に一覧が変わったら、確かめた物と違うので窓を出さない。 */
    const askedIds = runner.targets().map(item => item.id)
    if (selected.size > MAX_BATCH_DELETE_COUNT) {
      setError(`一度に削除できるのは${MAX_BATCH_DELETE_COUNT} 件までです。フォルダや検索で絞り込んで分けて削除してください。`)
      return
    }
    const request = {
      accountId: selectedAccountId,
      generation: batchRequestRef.current.generation + 1,
    }
    batchRequestRef.current = request
    const isCurrentRequest = () =>
      batchRequestRef.current.accountId === request.accountId &&
      batchRequestRef.current.generation === request.generation
    setError('')
    setDeleteBatchError('')
    try {
      const impacts = await Promise.all(
        [...selected].map(async (id) => {
          const response = await api.commonVars.deleteImpact(id, request.accountId)
          if (!response.success) throw new Error(response.error)
          if (!response.data || typeof response.data.canDelete !== 'boolean' || !validNonNegInt(response.data.total) || !validNonNegInt(response.data.blockingTotal)) throw new Error('invalid_delete_impact')
          return { id, impact: response.data }
        }),
      )
      if (!isCurrentRequest()) return
      const blocked = impacts.filter(({ impact }) => !impact.canDelete)
      if (blocked.length > 0) {
        const references = blocked.reduce((sum, { impact }) => sum + impact.total, 0)
        setError(`${formatNumber(blocked.length)} 件は、合計${references}か所で使用中のため削除できません。`)
        return
      }
    } catch (saveFailure) {
      if (!isCurrentRequest()) return
      const fieldFailure = saveErrors.capture(saveFailure)
      { if (!fieldFailure)

      setError('使用先を確認できないため削除できません。もう一度お試しください。') }
      return
    }

    if (!isCurrentRequest())


 return
    const check = runner.verify(askedIds)
    if (!check.same) {
      setError(check.ids.length ? BULK_CHANGED_NOTICE : `選んだ物は${BULK_MISSING_REASON}。選び直してください。`)
      return
    }
    const targets = check.rows
    if (targets.length !== selected.size) {
      if (!saveErrors.fail("selected", '選択した共通情報を確認できませんでした。状態を読み直してから、もう一度お試しください。'))
      setError('選択した共通情報を確認できませんでした。状態を読み直してから、もう一度お試しください。')
      return
    }
    setBatchReason('')
    setDeleteTargets(targets)
  }

type RemoveCommonVarsContext = {
  batchReason: string
  batchRequestRef: RefObject<{ accountId: string | null; generation: number; }>
  runner: BulkRunner<CommonVar>
  deleteTargets: CommonVar[]
  deleting: boolean
  load: () => Promise<void>
  saveErrors: ReturnType<typeof useSaveFormErrors>
  selectedAccountId: string | null
  setBatchReason: Dispatch<SetStateAction<string>>
  setDeleteBatchError: Dispatch<SetStateAction<string>>
  setDeleteTargets: Dispatch<SetStateAction<CommonVar[]>>
  setDeleting: Dispatch<SetStateAction<boolean>>
  setSelected: Dispatch<SetStateAction<Set<string>>>
}

export async function removeCommonVars({ batchReason, batchRequestRef, runner, deleteTargets, deleting, load, saveErrors, selectedAccountId, setBatchReason, setDeleteBatchError, setDeleteTargets, setDeleting, setSelected }: RemoveCommonVarsContext) {
    if (deleteTargets.length === 0 || !selectedAccountId || deleting || runner.blocked) return
    if (reasonRequirement.check(batchReason)) {
      setDeleteBatchError('削除した理由を入力してください。')
      return
    }
    const request = {
      accountId: selectedAccountId,
      generation: batchRequestRef.current.generation + 1,
    }
    batchRequestRef.current = request
    const isCurrentRequest = () =>
      batchRequestRef.current.accountId === request.accountId &&
      batchRequestRef.current.generation === request.generation
    /* 押す直前に、窓の対象が今見えていて選ばれている行と同じかを ID の組で照らす。違えば送らない。 */
    const check = runner.verify(deleteTargets.map(item => item.id))
    if (!check.same) {
      setDeleteTargets(check.rows)
      setDeleteBatchError(check.rows.length ? BULK_CHANGED_NOTICE : `選んだ物は${BULK_MISSING_REASON}。閉じて選び直してください。`)
      return
    }
    const ids = check.ids
    setDeleting(true)
    setDeleteBatchError('')
    const reason = batchReason.trim()
    try {
      const out = await runner.each(ids, async (target) => {
        const result = await api.commonVars.delete(target.id, request.accountId, reason)
        if (!result.success) throw new Error(result.error)
      })
      if (!out || !isCurrentRequest()) return
      /* 途中で条件・権限が変わったら、選択と窓には触らず一覧だけ読み直す（知らせは仕組みが出す）。 */
      if (out.interrupted) { await load(); return }
      for (const { cause } of out.failed) saveErrors.capture(cause)
      const failed = out.failed.map(({ row }) => row)
      const missingNote = out.missing.length ? `${formatNumber(out.missing.length)} 件は${BULK_MISSING_REASON}。` : ''
      if (failed.length > 0) {
        setDeleteTargets(failed)
        setSelected(new Set(failed.map((item) => item.id)))
        setDeleteBatchError(
          failed.length === ids.length
            ? '選択した共通情報を削除できませんでした。状態を読み直してから、もう一度お試しください。'
            : `${missingNote}${formatNumber(failed.length)} 件の共通情報を削除できませんでした。削除できなかったものだけを残しています。`,
        )
        await load()
        return
      }
      if (out.succeeded.length === 0) {
        setDeleteBatchError(`選んだ物は${BULK_MISSING_REASON}。閉じて選び直してください。`)
        await load()
        return
      }

      if (out.missing.length) notifyToast(`${formatNumber(out.succeeded.length)} 件を削除しました。${formatNumber(out.missing.length)} 件は${BULK_MISSING_REASON}でした。`, { tone: 'info' })
      setDeleteTargets([])
      setBatchReason('')
      setSelected(new Set())
      await load()
    } finally {
      if (isCurrentRequest()) setDeleting(false)
    }
  }
