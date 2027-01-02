import { templateKind, type TemplateKind } from '@line-crm/shared'
import type { DistributionMode, TemplateDefinition, TemplateType } from '@/lib/hq-templates-api'

export const PAGE_TITLES: Record<TemplateType, string> = { tag: 'タグ', template: 'テンプレート', rich_menu: 'リッチメニュー', form: '回答フォーム', scenario: 'シナリオ' }
/** 一覧の段の住所（上の帯のパンくずの行き先）。シナリオのひな形はテンプレートの住所の中にある。 */
export const LIST_HREFS: Record<TemplateType, string> = { tag: '/hq/friend-attributes', template: '/hq/templates', rich_menu: '/hq/rich-menus', form: '/hq/form-submissions', scenario: '/hq/templates?type=scenario' }
export const EDIT_TITLES: Record<TemplateType, string> = { tag: 'タグのひな形', template: 'メッセージのひな形', rich_menu: 'リッチメニューのひな形', form: '回答フォームのひな形', scenario: 'シナリオのひな形' }
export const MODE_LABELS: Record<DistributionMode, string> = { create: '新しく作る', overwrite: '上書き', alias: '別名で作る' }

const STORE_LIST_HREFS: Record<TemplateType, string> = { tag: '/tags', template: '/templates', rich_menu: '/rich-menus', form: '/form-submissions', scenario: '/scenarios' }
const STORE_TEMPLATE_HREFS: Record<TemplateKind, string> = { message: '/templates', carousel: '/templates?tab=card_message', question: '/templates?tab=question', rich_message: '/templates?tab=rich_message', rich_video: '/templates?tab=rich_video', research: '/templates?tab=research', coupon: '/coupons' }
/** 配った先のアカウントへ入ったときに開く、配った物が並ぶ一覧。知らない種類はテンプレートの一覧。 */
export function storeListHref(type: TemplateType, definition: TemplateDefinition): string {
  const [hrefs, key]: [Record<string, string>, string] = type === 'template' && 'template' in definition
    ? [STORE_TEMPLATE_HREFS, templateKind(definition)]
    : [STORE_LIST_HREFS, type]
  return Object.hasOwn(hrefs, key) ? hrefs[key] : '/templates'
}
