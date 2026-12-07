import { screen, within } from '@testing-library/react'
import { PRECHECK_TITLES, type PrecheckKey } from '@/v8/account-new/precheck'

/** 事前確認は「はい／いいえ」が質問ごとに並ぶので、質問の群の中から選択肢を取る。 */
export function precheckChoice(key: PrecheckKey, label: string): HTMLInputElement {
  return within(screen.getByRole('group', { name: PRECHECK_TITLES[key] })).getByRole('radio', { name: label }) as HTMLInputElement
}
