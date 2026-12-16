// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { TemplateDefinition } from '@/lib/hq-templates-api'
import { formFriendFieldIds, hqFriendFieldOptions, referenceCount, sharedFriendFieldNote } from './definition'
import DistributionWindowFlow, { type DistributionWindowFlowProps } from './distribution-window-flow'

afterEach(cleanup)

const formWith = (blocks: unknown[]) => ({ schemaVersion: 1, form: { name: 'アンケート', description: null, fields: [], layout: { version: 2, header: [], sections: [{ id: 'p', name: '質問', blocks }] }, on_submit_tag_id: 'tag', on_submit_scenario_id: null, save_to_metadata: true } }) as unknown as TemplateDefinition

describe('統括の回答フォームと一緒に配る友だち情報欄', () => {
  it('答えを保存する先の情報欄を、重ならず出てきた順に拾い、参照先の数にも入れる', () => {
    const definition = formWith([
      { id: 'a', kind: 'input', type: 'text', name: 'a', label: 'a', destinations: { friendFieldIds: ['pet', 'kind'] } },
      { id: 'b', kind: 'input', type: 'text', name: 'b', label: 'b', destinations: { friendFieldIds: ['pet'] } },
    ])
    expect(formFriendFieldIds(definition)).toEqual(['pet', 'kind'])
    expect(referenceCount('form', definition)).toBe(3)
    const options = hqFriendFieldOptions([{ id: 'pet', name: 'ペットの名前', template_type: 'friend_field' }, { id: 'tag', name: 'VIP', template_type: 'tag' }])
    expect(options).toEqual([{ id: 'pet', name: 'ペットの名前', ecIsMaster: false }])
    expect(sharedFriendFieldNote(definition, options)).toBe('一緒に配る友だち情報欄：ペットの名前・（消えた情報欄）（ない店には作る）')
    expect(sharedFriendFieldNote(formWith([]), options)).toBeUndefined()
  })

  it('配る窓の「選ぶ」に、一緒に配る情報欄の1行を出す', () => {
    const noop = () => {}
    const props = {
      title: 'アカウントへ配る：アンケート', stage: 'accounts', busy: false, accounts: [], accountOf: (id: string) => ({ id, name: id }),
      selected: [], onSelected: noop, search: '', onSearch: noop, received: () => null, itemLabel: () => null,
      preflight: null, choices: {}, onChoice: noop, storeMode: () => '', onStoreMode: noop, bulkMode: '', onBulk: noop,
      expired: false, resolvable: false, pendingRun: null, result: null, onCheck: noop, onBack: noop, onRun: noop, onRecheckResult: noop, onClose: noop,
      chooseNote: '一緒に配る友だち情報欄：ペットの名前（ない店には作る）',
    } as unknown as DistributionWindowFlowProps
    render(<DistributionWindowFlow {...props} />)
    expect(screen.getByText('一緒に配る友だち情報欄：ペットの名前（ない店には作る）')).toBeTruthy()
  })
})
