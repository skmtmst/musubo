import type { AccountStyle } from '@line-crm/shared'
import { rememberedAccountStyle } from '@/hooks/use-account-style'
import { ACCOUNT_SELECTION_KEY } from '@/lib/hq-navigation'

/**
 * いま開いている店の型。画面の外枠がもう読んだ物を使い、むすぼんからは読みに行かない。
 * 統括の画面は店の型と関係が無いので、分からないものとして扱う。
 */
export function currentStyle(screen: string): AccountStyle | null {
  if (/^\/hq(?:\/|$)/.test(screen)) return null
  try {
    const account = window.localStorage.getItem(ACCOUNT_SELECTION_KEY)
    return account ? rememberedAccountStyle(account) : null
  } catch {
    return null
  }
}
