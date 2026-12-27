// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * 統括のひな形の未保存の確認：フォルダだけ変えた時・下書きを保存して続けて入力した時・保存に失敗した時も、
 * 離れる前に確かめる（入力が黙って消えない）。
 */
const state = vi.hoisted(() => ({ onSave: vi.fn(), create: vi.fn(), update: vi.fn(), assetsCreate: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams(''), usePathname: () => '/hq/templates' }))
vi.mock('next/link', () => ({ default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => React.createElement('a', { href, ...rest }, children) }))
vi.mock('@/contexts/account-context', () => ({ useAccount: () => ({ selectedAccountId: 'a-1', selectedAccount: { name: '店' }, accounts: [{ id: 'a-1', name: '店' }], loading: false }) }))
vi.mock('@/components/shell/page-chrome', () => ({ usePageTitle: () => {}, usePageCrumbs: () => {} }))
vi.mock('@/lib/use-feature-access', () => ({ useFeatureAccess: () => true }))
vi.mock('@/lib/staff-role', async original => ({ ...await original<typeof import('@/lib/staff-role')>(), useStaffRole: () => 'owner' }))
vi.mock('@/components/shared/drawer', () => ({ default: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div>{children}{footer}</div> }))
vi.mock('@/components/auto-replies/inline-action-list', async original => ({ ...await original<Record<string, unknown>>(), useActionOptions: () => ({ tags: [], fields: [], marks: [], scenarios: [], vars: [], templates: [], reminders: [], events: [], notificationRules: [] }) }))
vi.mock('@/lib/api', async original => {
  const actual = await original<typeof import('@/lib/api')>()
  return { ...actual, api: { ...actual.api,
    templates: { ...actual.api.templates, create: state.create, update: state.update, get: vi.fn() },
    broadcastMessageAssets: { ...actual.api.broadcastMessageAssets, create: state.assetsCreate, folders: { list: async () => ({ success: true, data: [] }) } },
    folders: { ...actual.api.folders, list: async () => ({ success: true, data: [] }) },
    tags: { ...actual.api.tags, list: async () => ({ success: true, data: [] }) },
    scenarios: { ...actual.api.scenarios, list: async () => ({ success: true, data: [] }) },
    friendFields: { list: async () => ({ success: true, data: [] }) },
    commonVars: { list: async () => ({ success: true, data: [] }) },
  } }
})

import TemplateMessageEditor from './message'
import TemplateRichEditor from './rich'
import TemplateRichVideoEditor from './rich-video'
import TemplateAssetEditor from './asset'
import Carousel from '../templates/carousel'
import QuestionNewV8 from '../templates/question-new'
import type { TemplateEditHost, TemplateHostContent } from './host'
import { verifiedStaffRole } from '@/test-utils/verified-staff-role'
import { forgetStaffIdentity } from '@/lib/staff-identity-state'

const video = { video: { originalContentUrl: 'https://worker.example/v.mp4', previewImageUrl: 'https://worker.example/p.jpg', area: { x: 0, y: 0, width: 1040, height: 520 } }, baseUrl: 'https://worker.example/map', altText: '動画が届きました', baseSize: { width: 1040, height: 520 }, actions: [] }
const content: Record<string, TemplateHostContent> = {
  rich_message: { kind: 'rich_message', name: '元の名前', payload: { baseUrl: 'https://worker.example/rich', baseSize: { width: 1040, height: 1040 }, shape: '1', tapAreas: [{ label: 'A', x: 0, y: 0, width: 100, height: 100, actionType: 'message', text: '予約したい' }] }, media: [] },
  rich_video: { kind: 'rich_video', name: '元の名前', messageContent: JSON.stringify(video), media: [{ kind: 'video', publicUrl: video.video.originalContentUrl, r2Key: 'v' }, { kind: 'image', publicUrl: video.video.previewImageUrl, r2Key: 'p' }] as never },
  carousel: { kind: 'carousel', name: '元の名前', messageContent: JSON.stringify([{ title: '1枚目', text: '本文', actions: [{ type: 'message', label: '予約する', text: '予約したい' }] }]), tapLimitMode: 'none', tapLimitText: null },
  question: { kind: 'question', name: '元の名前', question: { text: 'よろしいですか', tapMode: 'single', choices: [{ key: 'yes', label: 'はい', behavior: 'none' }] }, messageContent: 'よろしいですか' },
  coupon: { kind: 'coupon', name: '元の名前', payload: { title: '夏の券', startsAt: '2026-07-01T00:00', endsAt: '2026-08-01T00:00', instructions: 'お会計の前に見せてください', couponType: 'free' } },
  research: { kind: 'research', name: '元の名前', payload: { title: '満足度', questions: [{ key: 'q1', text: 'いかがでしたか', type: 'single', choices: ['良い', 'ふつう'] }] } },
}
type Editor = (host: TemplateEditHost) => React.ReactElement
const editors: Array<[string, Editor, string]> = [
  ['メッセージ', host => <TemplateMessageEditor id={null} visual={false} host={{ ...host, initialMessage: { name: '元の名前', messageType: 'text', messageContent: '明日のご案内です' } }} />, '保存する'],
  ['リッチメッセージ', host => <TemplateRichEditor host={{ ...host, initialContent: content.rich_message }} />, '保存する'],
  ['リッチビデオ', host => <TemplateRichVideoEditor host={{ ...host, initialContent: content.rich_video }} />, '保存して配る'],
  ['カルーセル', host => <Carousel host={{ ...host, initialContent: content.carousel }} />, '保存する'],
  ['質問', host => <QuestionNewV8 host={{ ...host, initialContent: content.question }} />, '保存する'],
  ['クーポン', host => <TemplateAssetEditor kind="coupon" host={{ ...host, initialContent: content.coupon }} />, '保存する'],
  ['リサーチ', host => <TemplateAssetEditor kind="research" host={{ ...host, initialContent: content.research }} />, '保存する'],
]
const onCancel = vi.fn()
const left = vi.fn()
/** 呼ぶ側（統括の画面）と同じように、フォルダは外が持つ。 */
function Parent({ editor, busy = false }: { editor: Editor; busy?: boolean }) {
  const [folder, setFolder] = React.useState('')
  return <><button type="button" onClick={() => setFolder('f-1')}>外でフォルダを変える</button>
    {editor({ description: '統括の見本', folders: [{ value: 'f-1', label: '夏' }], folder, onFolderChange: setFolder, busy, onSave: state.onSave, onCancel })}</>
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 60)) })
const nameField = () => screen.getByDisplayValue(/の名前$/) as HTMLInputElement
const cancel = async () => { await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'キャンセル' })[0]) }) }
const save = async (label: string) => { await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: label }).find(button => button.getAttribute('data-variant') === 'primary')!) }); await settle() }
const asked = () => screen.queryByText('保存していない変更があります')

beforeEach(() => { verifiedStaffRole('owner'); onCancel.mockReset(); left.mockReset(); state.onSave.mockReset().mockResolvedValue(true) })
afterEach(() => { cleanup(); forgetStaffIdentity(); vi.clearAllMocks() })

describe.each(editors)('統括の%s', (_kind, editor, saveLabel) => {
  it('何も変えていなければ、確かめずに一覧へ戻る', async () => {
    render(<Parent editor={editor} />); await settle()
    await cancel()
    expect(asked()).toBeNull(); expect(onCancel).toHaveBeenCalledTimes(1)
  })
  it('フォルダだけ変えても、離れる前に確かめる', async () => {
    render(<Parent editor={editor} />); await settle()
    fireEvent.click(screen.getByText('外でフォルダを変える')); await settle()
    await cancel()
    expect(asked()).not.toBeNull(); expect(onCancel).not.toHaveBeenCalled()
  })
  it('保存して画面に残り、続けて入力した分も離れる前に確かめる', async () => {
    render(<Parent editor={editor} />); await settle()
    fireEvent.change(nameField(), { target: { value: '次の名前' } })
    await save(saveLabel)
    expect(state.onSave).toHaveBeenCalledTimes(1)
    fireEvent.change(nameField(), { target: { value: '保存後の名前' } }); await settle()
    await cancel()
    expect(asked()).not.toBeNull(); expect(onCancel).not.toHaveBeenCalled()
  })
  it('保存できた後に続きの入力がなければ、確かめずに戻る', async () => {
    render(<Parent editor={editor} />); await settle()
    fireEvent.change(nameField(), { target: { value: '次の名前' } })
    fireEvent.click(screen.getByText('外でフォルダを変える'))
    await save(saveLabel)
    await cancel()
    expect(asked()).toBeNull(); expect(onCancel).toHaveBeenCalledTimes(1)
  })
  it('保存の通信中は、［キャンセル］でも別の画面へのリンクでも離れない', async () => {
    const view = render(<><Parent editor={editor} /><a href="/friends" onClick={event => { left(event.defaultPrevented); event.preventDefault() }}>友だちへ</a></>); await settle()
    fireEvent.change(nameField(), { target: { value: '次の名前' } })
    view.rerender(<><Parent editor={editor} busy /><a href="/friends" onClick={event => { left(event.defaultPrevented); event.preventDefault() }}>友だちへ</a></>); await settle()
    await cancel()
    await act(async () => { fireEvent.click(screen.getByText('友だちへ')) })
    expect(left).toHaveBeenCalledWith(true)
    expect(onCancel).not.toHaveBeenCalled(); expect(asked()).toBeNull()
  })
  it('保存できなかった時は、未保存のまま離れる前に確かめる', async () => {
    state.onSave.mockResolvedValue(false)
    render(<Parent editor={editor} />); await settle()
    fireEvent.change(nameField(), { target: { value: '次の名前' } })
    await save(saveLabel)
    expect(state.onSave).toHaveBeenCalledTimes(1)
    await cancel()
    expect(asked()).not.toBeNull(); expect(onCancel).not.toHaveBeenCalled()
  })
})
