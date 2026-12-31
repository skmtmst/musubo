'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '@/lib/api'
import { describeApiFailure } from '@/components/shared/api-error-message'
import { FormLeaveGuard } from '@/components/shared/form-leave-guard'
import Card, { CardHeader } from '@/components/shared/card'
import Checkbox from '@/components/shared/checkbox'
import Dialog from '@/components/shared/dialog'
import { Field } from '@/components/shared/form-controls'
import HelpTip from '@/components/shared/help-tip'
import Notice from '@/components/shared/notice'
import PermissionGatedButton from '@/components/shared/permission-gated-button'
import {
  SaveConflictBand,
  SaveConflictCompareDialog,
  isSaveConflict,
  saveConflictTitle,
  useSaveConflict,
  type SaveConflictDiffLine,
} from '@/components/shared/save-conflict'
import { SaveErrorField, SaveErrorScope, useSaveFormErrors } from '@/components/shared/save-form-errors'
import StatusBadge from '@/components/shared/status-badge'
import { TextArea } from '@/components/shared/text-field'
import { notifyToast } from '@/components/shared/toast'
import { salonChartsApi, type SalonChartNote } from '@/lib/api/salon-charts'
import { countCodePoints } from './salon-chart-model'
import styles from './salon-chart-tab.module.css'

function extractConflictNote(error: unknown): { currentNote: SalonChartNote | null; updatedAt: string } {
  if (!(error instanceof ApiError) || !error.data || typeof error.data !== 'object') {
    return { currentNote: null, updatedAt: '' }
  }
  const rec = error.data as Record<string, unknown>
  const currentNote = rec.currentNote && typeof rec.currentNote === 'object'
    ? (rec.currentNote as SalonChartNote)
    : null
  const updatedAt = typeof rec.updatedAt === 'string'
    ? rec.updatedAt
    : currentNote?.updatedAt ?? ''
  return { currentNote, updatedAt }
}

export default function SalonChartNoteCard({
  friendId,
  accountId,
  note,
  previousNotes,
  visitCountLabel,
  canEditNote,
  noteLockReason,
  onSaved,
}: {
  friendId: string
  accountId: string | null
  note: SalonChartNote | null
  previousNotes: readonly SalonChartNote[]
  visitCountLabel: string | null
  canEditNote: boolean
  noteLockReason?: string
  onSaved: () => Promise<void>
}) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [draftCaution, setDraftCaution] = useState('')
  const [draftAttention, setDraftAttention] = useState(false)
  const [expectedVersion, setExpectedVersion] = useState(0)
  const [saving, setSaving] = useState(false)
  const [fieldError, setFieldError] = useState('')
  const [saveError, setSaveError] = useState('')
  const formErrors = useSaveFormErrors()
  const conflictNoteRef = useRef<SalonChartNote | null>(null)
  const savingRef = useRef(false)

  const scopeKey = `${friendId}::${accountId ?? ''}`
  const scopeRef = useRef({ key: scopeKey, generation: 0 })
  if (scopeRef.current.key !== scopeKey) {
    scopeRef.current = { key: scopeKey, generation: scopeRef.current.generation + 1 }
  }
  useEffect(() => () => { scopeRef.current.generation += 1 }, [])
  useEffect(() => {
    setDialogOpen(false)
    setSaving(false)
    savingRef.current = false
    setFieldError('')
    setSaveError('')
    formErrors.reset()
    conflictNoteRef.current = null
  }, [scopeKey, formErrors])

  const conflict = useSaveConflict<SalonChartNote>({
    contextKey: `${scopeKey}::${dialogOpen ? 'open' : 'closed'}`,
    fetchLatest: async () => {
      if (conflictNoteRef.current) return conflictNoteRef.current
      const res = await salonChartsApi.overview(friendId, { limit: 1, accountId, reload: true })
      if (!res.success) return null
      conflictNoteRef.current = res.data.note
      return res.data.note
    },
    reload: async () => {
      const res = await salonChartsApi.overview(friendId, { limit: 1, accountId, reload: true })
      if (!res.success) return
      const latest = res.data.note
      setDraftCaution(latest?.cautionNote ?? '')
      setDraftAttention(Boolean(latest?.isAttention))
      setExpectedVersion(latest?.lockVersion ?? 0)
      conflictNoteRef.current = null
      conflict.clear()
      setSaveError('')
      setFieldError('')
      formErrors.reset()
      await onSaved()
    },
  })

  const openEditor = useCallback(() => {
    if (!canEditNote) return
    setDraftCaution(note?.cautionNote ?? '')
    setDraftAttention(Boolean(note?.isAttention))
    setExpectedVersion(note?.lockVersion ?? 0)
    setFieldError('')
    setSaveError('')
    formErrors.reset()
    conflictNoteRef.current = null
    conflict.clear()
    setDialogOpen(true)
  }, [canEditNote, note, conflict, formErrors])

  const handleSave = async () => {
    if (!canEditNote || savingRef.current) return
    if (countCodePoints(draftCaution) > 2000) {
      setFieldError('毎回の注意は2,000文字以内で入力してください')
      return
    }
    savingRef.current = true
    setSaving(true)
    setFieldError('')
    setSaveError('')
    formErrors.reset()
    const requestedScope = scopeRef.current.generation
    try {
      const res = await salonChartsApi.saveNote(
        friendId,
        {
          cautionNote: draftCaution,
          isAttention: draftAttention,
          expectedVersion,
        },
        { accountId },
      )
      if (scopeRef.current.generation !== requestedScope) return
      if (!res.success) {
        setSaveError(res.error || '毎回の注意を保存できませんでした。もう一度お試しください。')
        return
      }
      conflict.clear()
      setDialogOpen(false)
      setSaving(false)
      notifyToast('毎回の注意を保存しました', { tone: 'success' })
      await onSaved()
    } catch (caught) {
      if (scopeRef.current.generation !== requestedScope) return
      if (formErrors.capture(caught)) return
      if (isSaveConflict(caught)) {
        const extracted = extractConflictNote(caught)
        conflictNoteRef.current = extracted.currentNote
        conflict.mark(extracted.updatedAt)
        return
      }
      setSaveError(describeApiFailure(caught, '毎回の注意の保存'))
    } finally {
      if (scopeRef.current.generation === requestedScope) {
        savingRef.current = false
        setSaving(false)
      }
    }
  }

  const compareLines: SaveConflictDiffLine[] | null = conflict.latest
    ? (() => {
        const lines: SaveConflictDiffLine[] = []
        if (draftAttention !== conflict.latest.isAttention) {
          lines.push({
            kind: 'change',
            text: `要注意：あなたの入力「${draftAttention ? '要注意' : '通常'}」／最新の保存「${conflict.latest.isAttention ? '要注意' : '通常'}」`,
          })
        }
        if (draftCaution.trim() !== conflict.latest.cautionNote.trim()) {
          lines.push({
            kind: 'change',
            text: `注意内容：あなたの入力「${draftCaution.trim() || 'なし'}」／最新の保存「${conflict.latest.cautionNote.trim() || 'なし'}」`,
          })
        }
        return lines
      })()
    : null

  const hasCurrentContent = Boolean(note && (note.cautionNote.trim().length > 0 || note.isAttention))
  const metaParts = [
    note?.updatedByStaffName ? `更新：${note.updatedByStaffName}` : '',
    visitCountLabel ?? '',
  ].filter(Boolean)

  return (
    <>
      <FormLeaveGuard capture={false} dirty={dialogOpen && (draftCaution !== (note?.cautionNote ?? '') || draftAttention !== Boolean(note?.isAttention))} busy={saving} />
      <Card layout="vertical" padding="default" gap="var(--polish-space-field)">
        <CardHeader
          size="content"
          headingLevel={3}
          title="毎回の注意（固定）"
          help={(
            <HelpTip label="毎回の注意の補足">
              担当者の不在時やヘルプ対応での施術事故を防ぐため、常にこの店舗のスタッフ全員へ共有されます。他のスタッフに伏せたい相談事は、来店ごとのカルテで「担当スタッフとオーナー・管理者のみ」を選んで記録してください。
            </HelpTip>
          )}
          action={note?.isAttention ? <StatusBadge tone="warning">要注意</StatusBadge> : undefined}
        />

        {hasCurrentContent && note ? (
          <div className={styles.noteCallout} data-attention={note.isAttention ? 'true' : undefined}>
            {note.isAttention ? (
              <p className={styles.noteBody}>
                {note.cautionNote.trim() || '要注意に設定されています（詳細の記入なし）'}
              </p>
            ) : (
              <p className={styles.noteBody}>{note.cautionNote}</p>
            )}
            {metaParts.length > 0 ? (
              <p className={styles.noteMeta} title={metaParts.join('・')}>{metaParts.join('・')}</p>
            ) : null}
          </div>
        ) : (
          <p className={styles.noteEmpty}>まだ登録されていません</p>
        )}

        <div className={styles.noteFooter}>
          <p className={styles.noteScopeHint}>店舗スタッフ全員に共有（お客さま非公開）</p>
          <PermissionGatedButton
            allowed={canEditNote}
            deniedReason={noteLockReason}
            size="compact"
            variant="secondary"
            onClick={openEditor}
          >
            編集する
          </PermissionGatedButton>
        </div>

        {/* 現在の店舗に注意が未登録でも、引き継ぎ前の店舗の注意は畳まず常に見える場所へ出す。 */}
        {previousNotes.length > 0 ? (
          <div className={styles.prevNoteList} aria-label="引き継ぎ前の店舗の毎回の注意">
            {previousNotes.map((prev) => {
              const storeLabel = prev.previousStoreLabel ?? `前の店：${prev.previousStoreName || '前の店舗'}`
              return (
                <div
                  key={`${prev.lineAccountId}:${prev.updatedAt}`}
                  className={styles.prevNoteItem}
                  data-attention={prev.isAttention ? 'true' : undefined}
                >
                  <div className={styles.badgeRow}>
                    <StatusBadge tone="neutral" size="compact">{storeLabel}</StatusBadge>
                    {prev.isAttention ? <StatusBadge tone="warning" size="compact">要注意</StatusBadge> : null}
                    <span className={styles.readOnlyLabel}>閲覧のみ</span>
                  </div>
                  <p className={styles.noteBody}>
                    {prev.cautionNote.trim() || (prev.isAttention ? '要注意に設定されています' : '記録なし')}
                  </p>
                </div>
              )
            })}
          </div>
        ) : null}
      </Card>

      <SaveErrorScope errors={formErrors}><Dialog
        open={dialogOpen}
        title="毎回の注意を編集"
        description="この店舗のスタッフ全員に表示されます（お客さまには非公開）。他のスタッフに伏せたい相談事は、来店ごとのカルテで範囲を絞って記録してください。"
        confirmLabel="保存する"
        cancelLabel="キャンセル"
        busy={saving}
        busyLabel="保存中…"
        dirty={
          dialogOpen && (
            draftCaution !== (note?.cautionNote ?? '')
            || draftAttention !== Boolean(note?.isAttention)
          )
        }
        onConfirm={() => void handleSave()}
        onCancel={() => {
          if (!saving) setDialogOpen(false)
        }}
      >
        <div className={styles.noteDialogStack}>
          {conflict.conflict ? (
            <SaveConflictBand
              title={saveConflictTitle(conflict.conflict.updatedAt, '毎回の注意', '')}
              compareBusy={conflict.compareBusy}
              onCompare={() => void conflict.compare()}
              onReload={() => void conflict.reloadLatest()}
            />
          ) : null}
          {saveError ? <Notice tone="danger" message={saveError} onClose={() => setSaveError('')} /> : null}
          <SaveErrorField names={['isAttention']}>
            <Checkbox
              checked={draftAttention}
              disabled={saving}
              onCheckedChange={setDraftAttention}
            >
              要注意にする（アレルギー・薬剤かぶれなど施術前に必ず確認）
            </Checkbox>
          </SaveErrorField>
          <Field
            label="毎回の注意"
            optional
            error={fieldError || undefined}
            count={{ value: countCodePoints(draftCaution), max: 2000 }}
          >
            <SaveErrorField names={['cautionNote']}>
              <TextArea
                rows={4}
                maxLength={2000}
                value={draftCaution}
                disabled={saving}
                placeholder="例：耳まわりと襟足がしみやすいため、カラー塗布の前に保護オイルを厚めに塗る。"
                onChange={(event) => {
                  setDraftCaution(event.target.value)
                  if (fieldError) setFieldError('')
                }}
              />
            </SaveErrorField>
          </Field>
        </div>
      </Dialog></SaveErrorScope>

      <SaveConflictCompareDialog
        open={conflict.compareOpen}
        error={conflict.compareError}
        lines={compareLines}
        onReload={() => void conflict.reloadLatest()}
        onCancel={conflict.closeCompare}
      />
    </>
  )
}
