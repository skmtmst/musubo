// @vitest-environment happy-dom
import React, { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyMessageKindState } from '@/components/scenarios/message-kind-fields'
import type { InsertTextFieldHandle } from '@/components/shared/insert-text-field'
import { useFormErrors } from '@/lib/use-form-errors'
import { emptyStepForm, type StepFormState } from './detail-model'
import { ScenarioStepForm } from './scenario-step-form'

vi.mock('@/lib/use-insert-token-names', () => ({
  useInsertTokenNames: () => [],
}))

vi.mock('@/contexts/account-context', () => ({
  useAccount: () => ({
    selectedAccountId: 'account-a',
    selectedAccount: { id: 'account-a', name: '本店' },
    accounts: [{ id: 'account-a', name: '本店' }],
    loading: false,
  }),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function Harness({ tags, tagsStatus, onRetryTags }: { tags: { id: string; name: string; groupId?: string | null }[]; tagsStatus?: 'loading' | 'ready' | 'error'; onRetryTags?: () => void }) {
  const [stepForm, setStepForm] = useState<StepFormState>(() => ({ ...emptyStepForm(1), messageType: 'text', messageContent: 'こんにちは', onReachTagId: 'tag-vip' }))
  const [kindState, setKindState] = useState(emptyMessageKindState)
  const stepFields = useFormErrors()
  const stepBodyRef = useRef<HTMLTextAreaElement | InsertTextFieldHandle | null>(null)
  return (
    <ScenarioStepForm
      editingStepId={null}
      stepDraft={{ pendingAgo: null, conflictAgo: null, label: null, clear: vi.fn(), overwrite: vi.fn(), restore: vi.fn(), loadLatest: vi.fn() } as unknown as Parameters<typeof ScenarioStepForm>[0]['stepDraft']}
      restoreStepDraft={vi.fn()}
      loadLatestStepDraft={vi.fn()}
      stepForm={stepForm}
      setStepForm={setStepForm}
      stepFields={stepFields}
      deliveryMode="absolute_time"
      scenario={null}
      setActionTarget={vi.fn()}
      templates={[]}
      folderAccountId="account-a"
      kindState={kindState}
      setKindState={setKindState}
      stepBodyRef={stepBodyRef}
      setStepTargetOpen={vi.fn()}
      tags={tags}
      tagsStatus={tagsStatus}
      onRetryTags={onRetryTags}
      stepError=""
      handleSaveStep={vi.fn(async () => {})}
      stepSaving={false}
      closeStepForm={vi.fn()}
      accountName="本店"
      stepFormPreview={{ offsetDays: 0, offsetHours: 0, offsetMinutes: 0 }}
    />
  )
}

describe('到達したらタグ付与の読み込みの状態', () => {
  it('読み込み中は、保存したタグを「今は選べません」と言わない', () => {
    render(<Harness tags={[]} tagsStatus="loading" />)
    expect(document.body.textContent).toContain('読み込み中')
    expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
  })

  it('読めなかった時は失敗と出し、窓の「もう一度読み込む」で読み直す', async () => {
    const onRetryTags = vi.fn()
    render(<Harness tags={[]} tagsStatus="error" onRetryTags={onRetryTags} />)
    expect(document.body.textContent).toContain('タグを読み込めませんでした')
    expect(document.body.textContent).not.toMatch(/今は選べません|現在は選べません/)
    fireEvent.click(screen.getByRole('button', { name: '到達したらタグ付与' }))
    fireEvent.click(await screen.findByRole('button', { name: 'もう一度読み込む' }))
    expect(onRetryTags).toHaveBeenCalledTimes(1)
  })

  it('読み終えて保存したタグが無い時だけ、選び直しを求める', () => {
    render(<Harness tags={[{ id: 'tag-other', name: '別のタグ' }]} tagsStatus="ready" />)
    expect(document.body.textContent).toContain('タグは今は選べません')
  })
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('タグを読めない時も、窓に失敗を出したまま「なし」を選べる', async () => {
  render(<Harness tags={[{ id: 'tag-old', name: '前のアカウントのタグ' }]} tagsStatus="error" onRetryTags={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '到達したらタグ付与' }))
  const dialogs = await screen.findAllByRole('dialog')
  const picker = dialogs[dialogs.length - 1]
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(within(picker).queryByRole('radio', { name: '前のアカウントのタグ' })).toBeNull()
  fireEvent.click(within(picker).getByRole('radio', { name: '-- なし --' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
