// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://worker.test'
})

import { BroadcastAudienceStep } from './broadcast-audience-step'

afterEach(cleanup)

type Status = 'loading' | 'ready' | 'error'
function show(o: { targetMode: 'scenario' | 'tag'; scenarioId?: string; scenariosStatus?: Status | 'idle'; tagId?: string; excludeTagId?: string; tagsStatus?: Status; tags?: { id: string; name: string }[] }) {
  render(
    <BroadcastAudienceStep
      audienceDisplayCount={null} audienceNotice={null} condition={null}
      excludeTagId={o.excludeTagId ?? ''} exclusionNote={null} onRetryTags={undefined}
      openConditionDialog={() => {}} preflight={null} preflightStatus="idle" runPreflight={async () => {}}
      scenarioId={o.scenarioId ?? ''} scenarios={[]} scenariosStatus={o.scenariosStatus ?? 'ready'}
      selectedAccountId="acc-1" setCondition={() => {}} setExcludeTagId={() => {}} setScenarioId={() => {}}
      setTagId={() => {}} setTargetMode={() => {}} shows={() => true}
      tagId={o.tagId ?? ''} tags={(o.tags ?? []) as never} tagsStatus={o.tagsStatus ?? 'ready'} targetMode={o.targetMode}
    />,
  )
}
const field = (label: string) => {
  const found = [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector(`[aria-label="${label}"]`) || el.getAttribute('aria-label') === label || el.textContent?.includes(label))
  if (!found) throw new Error(`no field ${label}`)
  return found
}
const invalid = (el: HTMLElement) => el.querySelector('[aria-invalid="true"]') !== null

describe('配信対象の選ぶ欄は、候補の読み込みの状態を分けて出す', () => {
  it('選んであるシナリオは、候補を読み込み中なら赤くせず読み込み中と出す', () => {
    show({ targetMode: 'scenario', scenarioId: 'sc-1', scenariosStatus: 'idle' })
    expect(field('どのシナリオ').textContent).toContain('読み込み中')
    expect(invalid(field('どのシナリオ'))).toBe(false)
  })
  it('選んであるシナリオは、候補を読み込めなかった時にそう出す', () => {
    show({ targetMode: 'scenario', scenarioId: 'sc-1', scenariosStatus: 'error' })
    expect(field('どのシナリオ').textContent).toContain('シナリオを読み込めませんでした')
    expect(invalid(field('どのシナリオ'))).toBe(false)
  })
  it('選んであるシナリオが、読み込んだ候補（0件）に無い時は選び直しを求める', () => {
    show({ targetMode: 'scenario', scenarioId: 'sc-1', scenariosStatus: 'ready' })
    expect(field('どのシナリオ').textContent).toContain('シナリオは今は選べません')
    expect(invalid(field('どのシナリオ'))).toBe(true)
  })
  it('選んであるタグは、候補を読み込めなかった時にそう出す', () => {
    show({ targetMode: 'tag', tagId: 'tg-1', tagsStatus: 'error' })
    expect(field('どのタグ').textContent).toContain('タグを読み込めませんでした')
    expect(invalid(field('どのタグ'))).toBe(false)
  })
  it('選んであるタグが、読み込んだ候補（0件）に無い時は選び直しを求める', () => {
    show({ targetMode: 'tag', tagId: 'tg-1', tagsStatus: 'ready' })
    expect(field('どのタグ').textContent).toContain('タグは今は選べません')
    expect(invalid(field('どのタグ'))).toBe(true)
  })
  it('除くタグは、候補を読み込み中なら赤くせず読み込み中と出す', () => {
    show({ targetMode: 'tag', tagId: '', excludeTagId: 'tg-2', tagsStatus: 'loading' })
    expect(field('除くタグ').textContent).toContain('読み込み中')
    expect(invalid(field('除くタグ'))).toBe(false)
  })
  it('除くタグは、候補を読み込めなかった時にそう出す', () => {
    show({ targetMode: 'tag', tagId: '', excludeTagId: 'tg-2', tagsStatus: 'error' })
    expect(field('除くタグ').textContent).toContain('タグを読み込めませんでした')
  })
})
