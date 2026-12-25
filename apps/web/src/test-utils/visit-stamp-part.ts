import { fireEvent, screen, within } from '@testing-library/react'

/** 来店スタンプの設定の一覧から1行を押し、開いた窓を返す。 */
export async function openStampPart(label: 'カードの見た目' | '特典' | '有効期限' | 'たまり方' | 'ボーナス・倍率' | '店頭のQR' | '店員の暗証番号') {
  const rows = await screen.findByRole('region', { name: '来店スタンプの設定' })
  fireEvent.click(within(rows).getByRole('button', { name: new RegExp(`^${label}`) }))
  return screen.findByRole('dialog', { name: label })
}
