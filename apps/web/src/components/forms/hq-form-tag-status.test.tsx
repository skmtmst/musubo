// @vitest-environment happy-dom
import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FormDefinition } from '@/lib/hq-templates-api'
import type { FormRefs } from './form-refs'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/hq/templates',
  useSearchParams: () => new URLSearchParams(),
}))

import HqFormDefinitionEditor from './hq-form-definition-editor'

const definition: FormDefinition = {
  form: { id: 'hq-form-1', name: '来店アンケート', description: null, fields: [], on_submit_tag_id: 'tag-saved', on_submit_scenario_id: null },
}
const refs = (tags: FormRefs['tags']): FormRefs => ({ tags, friendFields: [], scenarios: [], reminders: [], templates: [] })
const field = () => [...document.querySelectorAll<HTMLElement>('[data-entity-picker-field]')].find((el) => el.querySelector('button[aria-label^="回答したときに付けるタグ"]'))!

afterEach(cleanup)

it('付けるタグの候補を読み込み中は、読み込み中と出し、今は選べないとは言わない', () => {
  render(<HqFormDefinitionEditor definition={definition} refs={refs([])} tagsStatus="loading" onCancel={vi.fn()} onSave={vi.fn()} />)
  expect(field().textContent).toContain('読み込み中')
  expect(field().textContent).not.toContain('選べません')
})

it('付けるタグの候補を読み込めなかった時は、タグを読み込めなかったと出す', () => {
  render(<HqFormDefinitionEditor definition={definition} refs={refs([])} tagsStatus="error" onCancel={vi.fn()} onSave={vi.fn()} />)
  expect(field().textContent).toContain('タグを読み込めませんでした')
})

it('読み終えた候補に保存したタグが無い時は、タグは今は選べないと出す', () => {
  render(<HqFormDefinitionEditor definition={definition} refs={refs([{ id: 'tag-other', name: '常連' }])} tagsStatus="ready" onCancel={vi.fn()} onSave={vi.fn()} />)
  expect(screen.getByText('タグは今は選べません')).toBeTruthy()
})
