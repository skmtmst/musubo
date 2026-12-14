'use client'

/*
 * 統括の「アカウントへ配る」窓（Pen hq-distribute-popup：流れ gmJsh・足した状態 E19N3U・スマホ C3OKm）。
 * 一覧や詳細の上に重ね、窓の中を ① 選ぶ → ② 確かめる → ③ 配る → ④ 結果 と切り替える。
 * テンプレート・タグ・回答フォーム・リッチメニューで同じ窓を使う。
 */
import type { ReactNode } from 'react'
import Dialog, { DialogActions } from '@/components/shared/dialog'
import { Steps } from '@/components/templates/steps'
import { ListFolderContext } from '@/components/shared/list-folder-context'

export type DistributionWindowStep = 'choose' | 'confirm' | 'run' | 'result'

const STEPS: Array<{ key: DistributionWindowStep; label: string }> = [
  { key: 'choose', label: '選ぶ' },
  { key: 'confirm', label: '確かめる' },
  { key: 'run', label: '配る' },
  { key: 'result', label: '結果' },
]

export default function DistributionWindow({ title, titleContent, step, busy, error, locked, dirty, onClose, lead, note, actions, children }: {
  /** 読み上げと題の文字（「アカウントへ配る：名前」）。 */
  title: string
  /** タグの札など、文字の代わりに出す題。 */
  titleContent?: ReactNode
  step: DistributionWindowStep
  busy?: boolean
  error?: string
  /** 配っている間は閉じられない。 */
  locked?: boolean
  /** 閉じる前に破棄を確かめるか。渡さないときは窓の中の入力の変化で決まる。 */
  dirty?: boolean
  onClose: () => void
  /** 下の帯の左（配る版・配布方法を選ぶと配れます など）。 */
  lead?: ReactNode
  note?: ReactNode
  actions: ReactNode
  children: ReactNode
}) {
  const index = STEPS.findIndex((item) => item.key === step)
  return <Dialog
    open
    title={title}
    titleContent={titleContent}
    size="wide"
    designWidth={960}
    designHeaderHeight={64}
    contentLayout="form"
    busy={busy}
    dirty={dirty}
    error={error}
    showCloseButton={!locked}
    onCancel={locked ? () => undefined : onClose}
    stepKey={step}
    steps={<Steps label="配る手順" steps={STEPS.map((item, position) => ({ key: item.key, label: item.label, state: position < index ? 'done' : position === index ? 'current' : 'todo' }))} currentKey={step} readOnly />}
    footer={<DialogActions leadingAction={lead} note={note}>{actions}</DialogActions>}
  >
    {/* 窓の外の一覧（フォルダの無い画面）の決まりを持ち込まず、アカウントのフォルダの丸はアカウントごとに決める。 */}
    <ListFolderContext.Provider value={null}>{children}</ListFolderContext.Provider>
  </Dialog>
}
