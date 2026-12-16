'use client'

import { useEffect, useState } from 'react'
import DetailPanel from '@/components/shared/detail-panel'
import { DetailContent, DetailField } from '@/components/shared/detail-content'
import ListState from '@/components/shared/list-state'
import MessagePhonePreview from '@/components/shared/message-phone-preview'
import { HQ_FIXED_TOKEN_NAMES } from '@/components/shared/hq-message-inserts'
import Button from '@/components/shared/button'
import { hqTemplatesApi, type HqTemplate, type MessageTemplateDefinition } from '@/lib/hq-templates-api'
import type { BroadcastBubble, TemplateQuestion } from '@/lib/api'

/** 統括の行の見え方。遅れて返った別の行の本文を表示しない。 */
export default function HqTemplateRowPreview({ row, onClose, onEdit, onDetail, canEdit, onPrev, onNext }: {
  row: HqTemplate; onClose: () => void; onEdit: () => void; canEdit: boolean; onDetail: () => void
  onPrev?: () => void; onNext?: () => void
}) {
  const [definition, setDefinition] = useState<MessageTemplateDefinition | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setDefinition(null); setFailed(false)
    void hqTemplatesApi.get(row.id).then(result => {
      if (!current) return
      if (result.template.id !== row.id || !('template' in result.definition)) throw new Error('invalid template')
      setDefinition(result.definition)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [row.id, attempt])
  let question: TemplateQuestion | null = null
  let invalidQuestion = false
  if (definition?.template.questionJson) {
    try { question = JSON.parse(definition.template.questionJson) as TemplateQuestion }
    catch { invalidQuestion = true }
  }
  const bubbles: BroadcastBubble[] | undefined = definition?.asset
    ? [{ id: 'hq-preview', type: definition.asset.kind, content: definition.asset.payload } as BroadcastBubble]
    : definition?.messageBubbles
  return <DetailPanel open title={row.name} onClose={onClose} onPrev={onPrev} onNext={onNext}
    hasPrev={Boolean(onPrev)} hasNext={Boolean(onNext)}
    actions={{ primary: <Button variant="primary" onClick={onDetail}>詳細を見る</Button>, secondary: canEdit ? <Button onClick={onEdit}>編集する</Button> : undefined }}>
    <DetailContent><DetailField label="LINEでの見え方">
      {failed || invalidQuestion ? <ListState kind="error" title="見え方を読み込めませんでした" onRetry={() => setAttempt(value => value + 1)} />
      : !definition ? <ListState kind="loading" title="見え方を読み込んでいます" />
      : <MessagePhonePreview title={null} messageType={definition.template.messageType}
        messageContent={definition.template.messageContent} messageBubbles={bubbles} question={question} tokenNames={HQ_FIXED_TOKEN_NAMES} />}
    </DetailField></DetailContent>
  </DetailPanel>
}
