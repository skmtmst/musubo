
import React, { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AreaProperties } from './area-properties'
import type { Area } from './area-types'
// @vitest-environment happy-dom
// : メニュー→選ぶ窓→確定。取消では保存値を変えない。

afterEach(() => cleanup())

const TAGS = [
  { id: 'tag-1', name: 'NEN会員' },
  { id: 'tag-2', name: '定期便' },
  { id: 'tag-3', name: '定期便提案対象' },
  { id: 'tag-4', name: 'ギフト' },
]

function Harness({ initial = [] as string[], initialScore = null as number | null }: { initial?: string[]; initialScore?: number | null }) {
  const [area, setArea] = useState<Area>({
    id: 'area-a',
    boundsX: 0,
    boundsY: 0,
    boundsWidth: 100,
    boundsHeight: 100,
    actionType: 'message',
    actionData: { text: '予約する' },
    intent: 'text',
    label: '予約する',
    tagIds: initial,
    scoreChange: initialScore,
  })
  const onUpdate = vi.fn((patch: Partial<Area>) => setArea((prev) => ({ ...prev, ...patch })))
  return (
    <>
      <AreaProperties
        area={area}
        pages={[]}
        tags={TAGS}
        templates={[]}
        forms={[]}
        trackedLinks={[]}
        taps={null}
        onUpdate={onUpdate}
        showManagementDetails={false}
      />
      <span data-testid="tag-ids">{(area.tagIds ?? []).join(',')}</span>
      <span data-testid="score-change">{area.scoreChange ?? ''}</span>
    </>
  )
}

function openTags() {
  fireEvent.click(screen.getByRole('button', { name: '行うことを足す' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /タグを付ける/ }))
  return screen.getByRole('dialog', { name: 'タグを選ぶ' })
}

describe('ボタンのタグ選び（・R19/R20）', () => {
  it('打つと候補が絞り込める', async () => {
    render(<Harness />)
    const dialog = openTags()
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '定期' } })
    await waitFor(() => expect(within(dialog).queryByRole('checkbox', { name: 'NEN会員' })).toBeNull())
    expect(within(dialog).getByRole('checkbox', { name: '定期便' })).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: '定期便提案対象' })).toBeTruthy()
  })
  it('まとまりの読み上げ名の入れ子がなく、各項目は個別の名前だけ', () => {
    render(<Harness />)
    const dialog = openTags()
    expect(dialog.querySelectorAll('label label')).toHaveLength(0)
    expect(within(dialog).getByRole('checkbox', { name: 'NEN会員' })).toBeTruthy()
    expect(within(dialog).getByRole('checkbox', { name: 'ギフト' })).toBeTruthy()
  })
  it('設定済みの行からタグを外せる', () => {
    render(<Harness initial={['tag-1']} />)
    fireEvent.click(screen.getByRole('button', { name: 'NEN会員' }))
    fireEvent.click(screen.getByRole('button', { name: 'タグを付ける：変更する' }))
    const dialog = screen.getByRole('dialog', { name: 'タグを選ぶ' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'NEN会員' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する（0件）' }))
    expect(screen.getByTestId('tag-ids').textContent).toBe('')
  })
  it('確定まで保存値を変えず、取消しても空の行を作らない', () => {
    render(<Harness />)
    let dialog = openTags()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'ギフト' }))
    expect(screen.getByTestId('tag-ids').textContent).toBe('')
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByRole('button', { name: 'ギフト' })).toBeNull()
    dialog = openTags()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'ギフト' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する（1件）' }))
    expect(screen.getByTestId('tag-ids').textContent).toBe('tag-4')
  })
  it('保存済みのスコアだけがある面は案内と読むだけの行を出し、タグ変更で消さず外せる', () => {
    render(<Harness initialScore={10} />)
    expect(screen.getByText(/タグや保存済みのスコアが設定されていると/)).toBeTruthy()
    expect(screen.getByText('+10 点（新しく足せません）')).toBeTruthy()
    expect(screen.queryByRole('spinbutton')).toBeNull()
    const dialog = openTags()
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'ギフト' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する（1件）' }))
    expect(screen.getByTestId('tag-ids').textContent).toBe('tag-4')
    expect(screen.getByTestId('score-change').textContent).toBe('10')
    fireEvent.click(screen.getByRole('button', { name: '保存済みスコアを外す' }))
    expect(screen.getByTestId('tag-ids').textContent).toBe('tag-4')
    expect(screen.getByTestId('score-change').textContent).toBe('')
    expect(screen.queryByText('+10 点（新しく足せません）')).toBeNull()
    expect(screen.getByText(/タグを設定すると、押されたことを受け取るしくみに切り替わります。/)).toBeTruthy()
  })
})

function IntentHarness({ intent }: { intent: 'datetime' | 'clipboard' }) {
  const [area, setArea] = useState<Area>({
    id: 'area-b',
    boundsX: 0,
    boundsY: 0,
    boundsWidth: 100,
    boundsHeight: 100,
    actionType: intent === 'datetime' ? 'datetimepicker' : 'clipboard',
    actionData: intent === 'datetime' ? { mode: 'date' } : { text: '' },
    intent,
    label: intent === 'datetime' ? '日時を選ぶ' : 'コピーする',
  })
  const onUpdate = vi.fn((patch: Partial<Area>) => setArea((prev) => ({ ...prev, ...patch })))
  return (
    <AreaProperties
      area={area}
      pages={[]}
      tags={[]}
      templates={[]}
      forms={[]}
      trackedLinks={[]}
      taps={null}
      onUpdate={onUpdate}
      showManagementDetails={false}
    />
  )
}

describe('日時を選ぶ・文字をコピーするボタン（O）', () => {
  it('日時の種類とはじめの値を入れられる', () => {
    render(<IntentHarness intent="datetime" />)
    expect(screen.getByLabelText('日時の種類')).toBeTruthy()
    expect(screen.getByPlaceholderText('例：2026-10-01')).toBeTruthy()
  })

  it('コピーする文字を入れられる', () => {
    render(<IntentHarness intent="clipboard" />)
    expect(screen.getByPlaceholderText('例：合言葉は「さくら」')).toBeTruthy()
  })

  it('種類の選択肢に日時・コピーが増えている', () => {
    render(<Harness />)
    const group = screen.getByRole('group', { name: '押したときの動き' })
    expect(within(group).getByRole('radio', { name: '日時を選ぶ' })).toBeTruthy()
    expect(within(group).getByRole('radio', { name: '文字をコピーする' })).toBeTruthy()
  })
})

describe('送るテンプレートを選ぶ窓', () => {
  it('見本を並べない窓で開き、テンプレートの候補を選べる', () => {
    const onUpdate = vi.fn()
    render(<AreaProperties
      area={{ id: 'area-a', boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, actionType: 'postback', actionData: {}, intent: 'template', label: '案内', templateId: null } as Area}
      pages={[]} tags={[]} forms={[]} trackedLinks={[]} taps={null} onUpdate={onUpdate} showManagementDetails={false} accountId={null}
      templates={[{ id: 'tpl-1', name: '予約前日のご案内', folderId: 'folder-1', messageType: 'text' }, { id: 'tpl-2', name: '発送完了のお知らせ', folderId: null, messageType: 'text' }]}
    />)
    fireEvent.click(screen.getByRole('button', { name: /送るテンプレート/ }))
    const dialog = screen.getByRole('dialog', { name: 'テンプレートを選ぶ' })
    expect(within(dialog).queryByLabelText('テンプレートの中身')).toBeNull()
    fireEvent.click(within(dialog).getByRole('radio', { name: '予約前日のご案内' }))
    expect(dialog.querySelector('[aria-label="選んだ候補の見え方"]')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '選択する' }))
    expect(onUpdate).toHaveBeenCalledWith({ templateId: 'tpl-1' })
  })
})

describe('回答フォームを開くボタンのフォームの読み込みの状態', () => {
  const formArea = { id: 'area-f', boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, actionType: 'uri', actionData: {}, intent: 'form', label: 'フォーム' } as Area
  function mount(status: 'loading' | 'ready' | 'error', onRetryCandidates = vi.fn()) {
    render(<AreaProperties area={formArea} pages={[]} tags={[]} templates={[]} forms={[]} trackedLinks={[]} taps={null} onUpdate={vi.fn()} showManagementDetails={false} liffId="liff-1"
      candidatesStatus={{ forms: status }} onRetryCandidates={onRetryCandidates} />)
    return onRetryCandidates
  }

  it('読み込み中は「まだありません」と言わない', () => {
    mount('loading')
    expect(document.body.textContent).not.toContain('回答フォームがまだありません')
  })

  it('読めなかった時は失敗と出し、もう一度読み込める', () => {
    const retry = mount('error')
    expect(document.body.textContent).not.toContain('回答フォームがまだありません')
    expect(document.body.textContent).toContain('回答フォームを読み込めませんでした')
    fireEvent.click(screen.getByRole('button', { name: 'もう一度読み込む' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('読み終えて1つも無い時だけ「まだありません」と出す', () => {
    mount('ready')
    expect(document.body.textContent).toContain('回答フォームがまだありません')
  })
})

const confirmOf = (dialog: HTMLElement) => within(dialog).getAllByRole('button').filter((button) => /^(選択する|選ぶ)$/.test(button.textContent ?? '')).at(-1) as HTMLButtonElement

it('計測リンクを読めない時も、窓に失敗を出したまま「使わない」を選べる', async () => {
  const urlArea = { id: 'area-u', boundsX: 0, boundsY: 0, boundsWidth: 100, boundsHeight: 100, actionType: 'uri', actionData: { uri: 'https://example.com' }, intent: 'uri', label: 'リンク', trackedLinkId: 'tl-1' } as unknown as Area
  render(<AreaProperties area={urlArea} pages={[]} tags={[]} templates={[]} forms={[]} trackedLinks={[{ id: 'tl-old', name: '前の計測リンク' }] as never} taps={null} onUpdate={vi.fn()} showManagementDetails={false} liffId="liff-1"
    candidatesStatus={{ trackedLinks: 'error' }} onRetryCandidates={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '計測リンクを使う' }))
  const picker = (await screen.findAllByRole('dialog')).at(-1)!
  expect(within(picker).getByRole('button', { name: 'もう一度読み込む' })).toBeTruthy()
  expect(within(picker).queryByRole('radio', { name: '前の計測リンク' })).toBeNull()
  fireEvent.click(within(picker).getByRole('radio', { name: '計測リンクを使わない（下のURLをそのまま開く）' }))
  expect(confirmOf(picker).disabled).toBe(false)
})
