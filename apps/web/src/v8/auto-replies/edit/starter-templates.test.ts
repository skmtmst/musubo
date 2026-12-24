import { describe, expect, it } from 'vitest'
import { EMPTY_FORM, STARTER_TEMPLATES } from './wizard-model'
import { actionIncompleteReason } from '@/components/auto-replies/action-completeness'

describe('自動応答ひな形「営業時間外の自動返信」', () => {
  it('未完成の「担当者へ知らせる」を含めず、ひな形の説明と中身が一致する', () => {
    const offHours = STARTER_TEMPLATES.find((tpl) => tpl.key === 'off-hours')
    expect(offHours).toBeTruthy()
    const applied = offHours!.apply(EMPTY_FORM)

    expect(applied.actions.some((a) => a.actionType === 'notify_staff')).toBe(false)
    expect(applied.actions.filter((a) => actionIncompleteReason(a) !== null)).toEqual([])
    expect(offHours!.lines.some((line) => line.includes('担当者へ知らせる'))).toBe(false)
    expect(applied.responseContent).toContain('営業時間外')
  })
})
