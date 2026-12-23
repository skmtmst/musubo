// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL ||= 'http://127.0.0.1:8788'
})

import { api } from '@/lib/api'
import Select from './select'
import EntitySelect from './entity-select'
import {
  SupportMarkBadge,
  SupportStatusBadge,
  resolveSupportMarkAppearance,
  supportMarkPill,
  supportPillContrastRatio,
  supportStatusSelectOptions,
} from './status-pill'
import MarkBasicFields from '@/v8/tags/mark-basic-fields'
import InboxFilterPanel from '@/components/chats/inbox-filter-panel'
import LinkedActionList from '@/components/friend-fields/linked-action-list'
import type { LinkedAction } from '@/components/friend-fields/tag-editor-v4'

afterEach(async () => {
  await act(async () => cleanup())
})

describe('対応状況と対応マークの札の統一', () => {
  it('初期3マークで色を変えていないものは、DBの初期色のまま受信箱と同じ色（赤・橙・緑）のStatusBadgeで出す', () => {
    const { container } = render(
      <div>
        <SupportMarkBadge mark={{ id: 'mark_untouched', name: '未対応', color: '#F59E0B' }} />
        <SupportMarkBadge mark={{ id: 'cloned-uuid-1', name: '対応中', color: '#3B82F6' }} />
        <SupportMarkBadge mark={{ id: 'mark_done', name: '解決済', color: '#10B981' }} />
        <SupportMarkBadge mark={{ id: 'mark-resolved', name: '対応済み', color: '#16a34a' }} />
      </div>,
    )
    const badges = [...container.querySelectorAll<HTMLElement>('[data-design-node="xRvDB"]')]
    expect(badges).toHaveLength(4)
    expect(badges.map((el) => [el.textContent, el.dataset.tone])).toEqual([
      ['未対応', 'danger'],
      ['対応中', 'warning'],
      ['解決済', 'success'],
      ['対応済み', 'success'],
    ])
  })

  it('店が選んだ自由な色はそのまま使い、薄い地と4.5:1以上の濃い文字色を計算し、マーク名を勝手に言い換えない', () => {
    const palette = ['#EF4B55', '#B86A00', '#06C755', '#2563D4', '#6B56CF', '#707981', '#94A3B8', '#FACC15', '#38BDF8', '#FFFFFF', '#111827']
    for (const hex of palette) {
      const resolved = resolveSupportMarkAppearance({ id: 'custom-1', name: '未対応', color: hex })
      if (hex === '#EF4444' || hex === '#F59E0B') continue
      expect(resolved.kind, `${hex} should remain custom`).toBe('custom')
      if (resolved.kind === 'custom') {
        expect(supportPillContrastRatio(resolved.ink, resolved.bg), `${hex} ink=${resolved.ink} bg=${resolved.bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }

    const { container } = render(
      <div>
        <SupportMarkBadge mark={{ id: 'mark_untouched', name: '未対応', color: '#2563D4' }} />
        <SupportMarkBadge mark={{ id: 'custom-archive-word', name: '保管', color: '#06C755' }} />
      </div>,
    )
    const [blueUnread, literalArchive] = [...container.querySelectorAll<HTMLElement>('[data-design-node="xRvDB"]')]
    expect(blueUnread.style.getPropertyValue('--status-dot').toLowerCase()).toBe('#2563d4')
    expect(literalArchive.textContent).toBe('保管')
  })

  it('対応マーク編集の色見本でも、未変更の初期マークは表示色と同じ色で出し、色を選んだら選んだ色の札になる', () => {
    const onColor = vi.fn()
    const { container, rerender } = render(
      <MarkBasicFields name="未対応" color="#F59E0B" onName={() => {}} onColor={onColor} />,
    )
    const previewBadge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    expect(previewBadge?.dataset.tone).toBe('danger')
    expect(previewBadge?.textContent).toBe('未対応')

    const currentSwatch = screen.getByRole('radio', { name: '現在の色（#F59E0B）' })
    expect(currentSwatch.style.backgroundColor.toLowerCase()).toMatch(/#ef4444|rgb\(239,\s*68,\s*68\)/)

    fireEvent.click(screen.getByRole('radio', { name: '青' }))
    expect(onColor).toHaveBeenCalledWith('#2563D4')

    rerender(<MarkBasicFields name="未対応" color="#2563D4" onName={() => {}} onColor={onColor} />)
    const updatedBadge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    expect(updatedBadge?.style.getPropertyValue('--status-dot').toLowerCase()).toBe('#2563d4')
  })

  it('Selectは閉じた値も開いた候補も同じ札で出し、絞り込みの「すべて」は札にせずキーボード操作を保つ', () => {
    const onChange = vi.fn()
    const options = supportStatusSelectOptions({ includeAll: 'すべて' })
    const { rerender } = render(
      <Select aria-label="対応状況で絞り込む" value="all" onChange={onChange} options={options} />,
    )

    const trigger = screen.getByRole('button', { name: '対応状況で絞り込む' })
    expect(trigger.textContent).toBe('すべて')
    expect(trigger.querySelector('[data-design-node="xRvDB"]')).toBeNull()

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const menuOptions = screen.getAllByRole('option')
    expect(menuOptions).toHaveLength(5)
    expect(menuOptions[0].querySelector('[data-design-node="xRvDB"]')).toBeNull()
    expect(menuOptions[0].getAttribute('aria-label')).toBeNull()
    expect(menuOptions.slice(1).map((opt) => [opt.getAttribute('aria-label'), opt.querySelector<HTMLElement>('[data-design-node="xRvDB"]')?.dataset.tone])).toEqual([
      ['未対応', 'danger'],
      ['対応中', 'warning'],
      ['保留', 'neutral'],
      ['対応済み', 'success'],
    ])

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('unread')

    rerender(<Select aria-label="対応状況で絞り込む" value="in_progress" onChange={onChange} options={options} />)
    const closedPill = screen.getByRole('button', { name: '対応状況で絞り込む' }).querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    expect(closedPill?.dataset.tone).toBe('warning')
    expect(closedPill?.textContent).toBe('対応中')
  })

  it('EntitySelectは対応マークの閉じた欄と開いた窓の両方で札を出し、解除用の選択肢や読み込み異常は文字のまま保つ', () => {
    const marks = [
      { id: 'mark_untouched', name: '未対応', color: '#F59E0B' },
      { id: 'mark_custom', name: '要折り返し', color: '#6B56CF' },
    ]
    const options = [
      { value: '', label: 'マークを外す' },
      ...marks.map((mark) => ({ value: mark.id, label: mark.name, pill: supportMarkPill(mark) })),
    ]

    const { container, rerender } = render(
      <EntitySelect aria-label="対応マーク" value="mark_untouched" onChange={() => {}} options={options} />,
    )
    const closedBadge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    expect(closedBadge?.dataset.tone).toBe('danger')
    expect(closedBadge?.textContent).toBe('未対応')

    fireEvent.click(screen.getByRole('button', { name: '対応マーク' }))
    const dialog = screen.getByRole('dialog')
    const dialogBadges = [...dialog.querySelectorAll<HTMLElement>('[data-design-node="xRvDB"]')]
    expect(dialogBadges.map((b) => b.textContent)).toEqual(['未対応', '要折り返し'])
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }))

    rerender(<EntitySelect aria-label="対応マーク" value="" onChange={() => {}} options={options} />)
    expect(container.querySelector('[data-design-node="xRvDB"]')).toBeNull()

    rerender(
      <EntitySelect
        aria-label="対応マーク"
        value="mark_untouched"
        candidatesStatus="loading"
        onChange={() => {}}
        options={marks.map((mark) => ({ value: mark.id, label: mark.name, pill: supportMarkPill(mark) }))}
      />,
    )
    expect(container.textContent).toContain('読み込み中…')
    expect(container.querySelector('[data-design-node="xRvDB"]')).toBeNull()

    rerender(
      <EntitySelect
        aria-label="対応マーク"
        value="mark_untouched"
        candidatesStatus="error"
        onChange={() => {}}
        options={marks.map((mark) => ({ value: mark.id, label: mark.name, pill: supportMarkPill(mark) }))}
      />,
    )
    expect(container.textContent).toContain('対応マークを読み込めませんでした')
    expect(container.querySelector('[data-design-node="xRvDB"]')).toBeNull()

    rerender(
      <EntitySelect
        aria-label="対応マーク"
        value="missing-id"
        candidatesStatus="ready"
        onChange={() => {}}
        options={marks.map((mark) => ({ value: mark.id, label: mark.name, pill: supportMarkPill(mark) }))}
      />,
    )
    expect(container.textContent).toContain('対応マークは今は選べません')
    expect(container.querySelector('[data-design-node="xRvDB"]')).toBeNull()
  })

  it('複数選択の対応マーク札は長い名前でも×で1件ずつ外せ、権限ロック時は×に灰色の印とキーボードでも届く理由の吹き出しを出す', () => {
    const long1 = { id: 'm1', name: '初回お問い合わせから24時間以内に必ず折り返し連絡が必要な重要顧客マーク', color: '#F59E0B' }
    const long2 = { id: 'm2', name: '配送日時の変更希望を受付済みで店舗担当者の最終確認を待っている対応マーク', color: '#2563D4' }
    const options = [long1, long2].map((m) => ({ value: m.id, label: m.name, pill: supportMarkPill(m) }))
    const onChange = vi.fn()

    const { rerender } = render(
      <EntitySelect aria-label="条件の対応マーク" values={['m1', 'm2']} onChange={onChange} options={options} />,
    )

    const removeFirst = screen.getByRole('button', { name: `${long1.name}を外す` })
    fireEvent.click(removeFirst)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(['m2'])
    expect(screen.queryByRole('dialog')).toBeNull()

    onChange.mockClear()
    rerender(
      <EntitySelect
        aria-label="条件の対応マーク"
        values={['m1', 'm2']}
        lockedReason="閲覧のみのため変更できません"
        onChange={onChange}
        options={options}
      />,
    )

    const lockedRemove = screen.getByRole('button', { name: `${long1.name}を外す` })
    expect(lockedRemove.hasAttribute('disabled')).toBe(false)
    expect(lockedRemove.getAttribute('aria-disabled')).toBe('true')
    expect(lockedRemove.hasAttribute('data-permission-locked')).toBe(true)

    fireEvent.focus(lockedRemove)
    expect(screen.getByRole('tooltip').textContent).toBe('閲覧のみのため変更できません')

    fireEvent.click(lockedRemove)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('置き換え先のsupportMarkPillは長い名前でも名前側だけを省略対象にし、（初期値）を別要素で保持する', () => {
    const longDefault = {
      id: 'm-default',
      name: '初回お問い合わせで担当者未割り当てのまま受付した標準対応マーク',
      color: '#F59E0B',
    }
    const { container } = render(
      <EntitySelect
        aria-label="置き換え先"
        value="m-default"
        size="full"
        onChange={() => {}}
        options={[
          { value: '', label: '選んでください' },
          {
            value: longDefault.id,
            label: `${longDefault.name}（初期値）`,
            pill: supportMarkPill(longDefault, '（初期値）'),
          },
        ]}
      />,
    )

    const wrap = container.querySelector<HTMLElement>('[data-support-mark-with-suffix]')
    expect(wrap).not.toBeNull()
    const badge = wrap?.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    const suffix = wrap?.querySelector<HTMLElement>('[data-support-mark-suffix]')
    expect(badge?.textContent).toBe(longDefault.name)
    expect(suffix?.textContent).toBe('（初期値）')
  })

  it('色が未取得・取得失敗の間は初期3マークと同じ名前でも灰色の札にし、連動アクションで色が届いたら店が設定した色へ更新する', async () => {
    expect(resolveSupportMarkAppearance({ id: 'm1', name: '未対応', color: undefined }).kind).toBe('tone')
    expect(resolveSupportMarkAppearance({ id: 'm1', name: '未対応', color: undefined })).toMatchObject({ tone: 'neutral' })
    expect(resolveSupportMarkAppearance({ id: 'm2', name: '対応中', color: null })).toMatchObject({ tone: 'neutral' })
    expect(resolveSupportMarkAppearance({ id: 'm3', name: '解決済', color: '' })).toMatchObject({ tone: 'neutral' })

    const resourcesSpy = vi.spyOn(api.commonActions, 'resources').mockResolvedValue({
      success: true,
      data: {
        tags: [],
        templates: [],
        scenarios: [],
        reminders: [],
        richMenus: [],
        webhooks: [],
        commonActions: [],
        supportMarks: [{ id: 'm-unread', name: '未対応' }],
      },
    } as Awaited<ReturnType<typeof api.commonActions.resources>>)

    let resolveMarks!: (value: Awaited<ReturnType<typeof api.supportMarks.list>>) => void
    const marksSpy = vi.spyOn(api.supportMarks, 'list').mockImplementation(
      () => new Promise((resolve) => { resolveMarks = resolve }),
    )

    try {
      const action: LinkedAction = {
        id: 'act-1',
        type: '対応',
        label: '未対応',
        timing: 'すぐに',
        definition: {
          id: 'act-1',
          type: 'set_support_mark',
          params: { markId: 'm-unread', delayMinutes: 0, cancelIfTagRemoved: true },
          onFailure: 'stop',
        },
      }
      const { container } = render(
        <LinkedActionList value={[action]} onChange={() => {}} accountId="acc-1" />,
      )
      fireEvent.click(screen.getByRole('button', { name: '未対応', exact: true }))

      // 色未確定時は灰色（neutral）の札を表示する
      await waitFor(() => {
        const badge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
        expect(badge?.textContent).toBe('未対応')
        expect(badge?.dataset.tone).toBe('neutral')
      })

      await act(async () => {
        resolveMarks({
          success: true,
          data: [{
            id: 'm-unread',
            name: '未対応',
            color: '#2563D4',
            friendCount: 0,
            isDefault: false,
            isInherited: false,
            automationRules: [],
          }],
        } as Awaited<ReturnType<typeof api.supportMarks.list>>)
      })

      await waitFor(() => {
        const badge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
        expect(badge?.style.getPropertyValue('--status-dot').toLowerCase()).toBe('#2563d4')
      })
    } finally {
      resourcesSpy.mockRestore()
      marksSpy.mockRestore()
    }
  })

  it('受信箱の絞り込みパネルでも閉じた値と開いた候補が同じ対応状況の札になり、「すべて」は札にならない', () => {
    const { rerender } = render(
      <InboxFilterPanel
        open
        value={{ status: 'all', assignee: 'all', channel: 'all', unreadOnly: false, quickFilter: 'all' }}
        operators={[]}
        onChange={() => {}}
        onReset={() => {}}
        onClose={() => {}}
      />,
    )
    const allTrigger = screen.getByRole('button', { name: '対応状況で絞り込む' })
    expect(allTrigger.querySelector('[data-design-node="xRvDB"]')).toBeNull()

    rerender(
      <InboxFilterPanel
        open
        value={{ status: 'on_hold', assignee: 'all', channel: 'all', unreadOnly: false, quickFilter: 'all' }}
        operators={[]}
        onChange={() => {}}
        onReset={() => {}}
        onClose={() => {}}
      />,
    )
    const holdTrigger = screen.getByRole('button', { name: '対応状況で絞り込む' })
    expect(holdTrigger.querySelector<HTMLElement>('[data-design-node="xRvDB"]')?.dataset.tone).toBe('neutral')
    fireEvent.click(holdTrigger)
    const opts = screen.getAllByRole('option')
    expect(opts[0].querySelector('[data-design-node="xRvDB"]')).toBeNull()
    expect(opts[1].querySelector<HTMLElement>('[data-design-node="xRvDB"]')?.dataset.tone).toBe('danger')
  })

  it('SupportStatusBadgeは正本の4状態をStatusBadgeで描く', () => {
    const { container } = render(<SupportStatusBadge status="resolved" />)
    const badge = container.querySelector<HTMLElement>('[data-design-node="xRvDB"]')
    expect(badge?.dataset.tone).toBe('success')
    expect(badge?.textContent).toBe('対応済み')
  })
})
