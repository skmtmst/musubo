import type { ReactNode } from 'react'
import { CreateDialog, CreatePage, type CreatePageProps } from '@/components/templates'

type ShellProps = CreatePageProps & {
  /** 窓で出すときの題（文字だけ）。 */
  windowTitle: string
  stepKey?: string
  /** 窓の下の帯の左に置く操作。ページでは下の帯の並びに入れる。 */
  windowLead?: ReactNode
  /** 窓で出すときの下の帯（左へ出した操作を除いた並び）。 */
  windowActions?: ReactNode
  onClose: () => void
}

/** 作る手順の外側。ページ（今までの形）か、一覧の上に開く窓（幅960）かを選ぶ。中身は同じ。 */
export function RichMenuCreateShell({ window: inWindow, ...props }: ShellProps & { window: boolean }) {
  const { windowTitle, stepKey, windowLead, windowActions, onClose, ...page } = props
  if (!inWindow) return <CreatePage {...page} />
  return <CreateDialog
    title={windowTitle} help={page.help} steps={page.steps} stepKey={stepKey} notice={page.notice}
    preview={page.preview} boardId={page.boardId} busy={page.busy} initialFocusId={stepKey === 'shape' ? 'rm-name' : undefined}
    footerLead={windowLead} footerActions={windowActions ?? page.footerActions} onClose={onClose}
  >
    {page.children}
  </CreateDialog>
}

/** 窓は body へ出るので、処理中に入力を止める fieldset を窓の中にも置く。ページでは外側の fieldset が効く。 */
export function WindowFields({ window: inWindow, disabled, children }: { window: boolean; disabled: boolean; children: ReactNode }) {
  return inWindow ? <fieldset disabled={disabled} className="contents">{children}</fieldset> : <>{children}</>
}
