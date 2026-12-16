import { readdirSync, readFileSync } from 'node:fs'
import { readUiSource } from '../../scripts/test-ui-source.mjs'
// @ts-expect-error 型を持たない点検の道具（.mjs）。
import { screensWithoutLeaveGuard } from '../../scripts/unsaved-guard-wiring.mjs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')

/*
 * DETAIL-04系（画面によって未保存の離脱警告が出る／出ない）の再発防止。
 *
 * 「未保存の編集状態」を持つ画面は、離脱の番兵を共通フック
 * `useUnsavedGuard`（+ ConfirmDialog）で持つことを機械的に確認する。
 * 新しい編集画面を足したら、GUARDED か COVERED_BY_PARENT か
 * EXEMPTIONS（理由つき）へ分類を追加する。未分類のままだとこのテストが落ちる。
 */

/** 未保存の編集状態を持つ画面の印。dirty系の名前・スナップショット・未保存の文言。 */
const DIRTY_SIGNATURE = /dirty|unsaved|savedSnapshot|未保存/i

/** 番兵を持つ画面。`useUnsavedGuard` と離脱確認ダイアログの両方が必要。 */
const GUARDED = [
  'components/scenarios/action-editor.tsx',
  'components/friends/advanced-search-dialog.tsx',
  'components/friend-fields/support-mark-rules-panel.tsx',
  'components/accounts/account-edit-modal.tsx',
  'components/broadcasts/broadcast-asset-manager.tsx',
  'components/shared/folder-add-dialog.tsx',
  'components/shared/folder-select.tsx',
  'components/shared/reply-template-picker.tsx',
  // 顧客情報の編集は自身の未保存確認で画面離脱を守る。
  'components/shared/customer-info-panel.tsx',
  'components/shared/use-inline-detail-guard.tsx',
  'v8/common-vars/list.tsx',
  'v8/templates/list.tsx',
  'v8/account-new/registration-unsaved-guard.tsx',
  'v8/hq-banners/project.tsx',
  'v8/restaurant/organization/organization.tsx',
  'v8/hq-banners/dialogs.tsx',
  'v8/hq/member-dialog.tsx',
  'v8/accounts-detail/dialogs.tsx',
  'v8/accounts-detail/senders-card.tsx',
  'v8/ec-auto-line/edit-drawer.tsx',
  'components/merged-person/merged-profile-dialog.tsx',
  'components/merged-person/merged-delivery-dialog.tsx',
  'v8/analytics/funnel-form.tsx',
  'v8/restaurant/line-followup/followup-board.tsx',
  'v8/events/use-event-absence.tsx',
  'v8/hq-starter-sets/catalog-editor.tsx',
  // 会社・連絡先とプール名の下書きは、共通の FormLeaveGuard が画面離脱を守る。
  'v8/hq/company-contact.tsx',
  'v8/ai-reply/qa-list.tsx',
  'v8/settings/pools/pools.tsx',
  // 友だち詳細の情報欄。保存前の入力があればタブ・ほかの画面へ移る前に確認する。
  'v8/friend-detail/info-tab.tsx',
  'v8/restaurant/organization/store-groups.tsx',
  'v8/inbox-chat/screen.tsx',
  // メールアドレスの下書きは use-email-connection.ts とカード内の離脱確認で保護する。
  'v8/settings/sns/email-card.tsx',
  // 電話のトーク。書きかけの返信は離れる前に確かめる。
  'v8/inbox-chat/mobile-talk-screen.tsx',
  'v8/settings/customer-look/screen.tsx',
  'v8/hq-deliveries/console.tsx',
  'v8/webhooks/incoming-actions.tsx',
  'components/shared/restaurant-floor-editor.tsx',
  'app/booking/bookings/detail/page.tsx',
  'app/analytics/page.tsx',
  'v8/automations/create/create.tsx',
  'v8/settings/pools/create.tsx',
  'v8/broadcasts/quick-send.tsx',
  'v8/auto-replies/quick-create.tsx',
  'v8/forms/list.tsx',
  'v8/contents/list.tsx',
  'v8/contents/media-replacement-dialog.tsx',
  'v8/contents/media-detail-dialog.tsx',
  'v8/webhooks/incoming.tsx',
  'v8/webhooks/outgoing.tsx',
  'v8/hq/account-dialogs.tsx',
  'v8/tags/folder-page.tsx',
  'v8/tags/tags-tab.tsx',
  'v8/hq-broadcasts/list.tsx',
  'v8/hq-templates/store-list.tsx',
  'v8/hq/home.tsx',
  'v8/friend-add/list.tsx',
  'v8/webinars/list.tsx',
  'v8/inflow-links/ad-mapping-dialog.tsx',
  'v8/inflow-links/ads.tsx',
  'v8/inflow-links/ad-connection-dialog.tsx',
  'v8/inflow-links/genre-dialog.tsx',
  'v8/inflow-links/site-script.tsx',
  'v8/inflow-links/edit-route-dialog.tsx',
  'v8/affiliate-offer-new/create.tsx',
  'v8/affiliates/create.tsx',
  'v8/affiliates/offer-form.tsx',
  'v8/nen-campaigns/column-edit-dialog.tsx',
  // 支払いの取り決めと紹介者名を一つの確認で保護する。
  'v8/affiliates/drawer.tsx',
  'app/analytics/reports/new/page.tsx',
  'v8/auto-replies/edit/wizard.tsx',
  'app/booking/menus/new/page.tsx',
  'app/booking/menus/staff/page.tsx',
  'app/booking/staff/new/page.tsx',
  'v8/common-vars-edit/new.tsx',
  'v8/conversions/create.tsx',
  'v8/contents/media-upload-dialog.tsx',
  'v8/settings/ec-commerce/connector.tsx',
  'v8/form-edit/edit.tsx',
  'v8/templates/asset-list.tsx',
  // 2026-10-07：入口は src/v8 の画面を出すだけ。番兵は画面（operator-edit）が持つ。
  'v8/line-notifications/operator-edit.tsx',
  'app/mileage/earning-rules/edit/v8-earning-rule-edit.tsx',
  /* 入口 page.tsx は V8 の画面を出すだけ。番兵は src/v8 の画面が持つ。 */
  'v8/mileage/reward-edit.tsx',
  'v8/mileage/earning-rules.tsx',
  'v8/nen-campaigns/column-intros.tsx',
  'app/nen-campaigns/page.tsx',
  // ★V8 マイペットのごはんの目安。下の帯の保存まで画面に残る変更を useUnsavedGuard で守る。
  'v8/nen-pets/feeding.tsx',
  'v8/reminders/new/new.tsx',
  'app/reminders/new/page.tsx',
  'v8/restaurant/google/profile-edit.tsx',
  'v8/restaurant/google/hours.tsx',
  // 自動配席の編集窓。保存前の変更を、離れる前に確認する。
  'v8/restaurant/tables/auto-assignment-dialog.tsx',
  'v8/restaurant/google/profile-hours.tsx',
  'v8/rich-menus/new/create.tsx',
  'app/rich-menus/new/page.tsx',
  // ★V8：入口（app/settings/file-scan/page.tsx）は src/v8 の画面を出すだけ。番兵は画面と同じ場所のフックが持つ。
  'v8/settings/file-scan/screen.tsx',
  'v8/settings/features/screen.tsx',
  'v8/settings/staff/create.tsx',
  'app/tags/fields/edit/page.tsx',
  'app/tags/fields/new/page.tsx',
  'app/tags/marks/edit/page.tsx',
  'app/tags/searches/edit/page.tsx',
  'v8/webhooks/create.tsx',
  'v8/conversions/create.tsx',
  'v8/form-edit/edit.tsx',
  'v8/friend-add/editor.tsx',
  'v8/inflow-links/new/create.tsx',
  // ★V8 共通変数の編集・作る（src/v8/common-vars-edit）。useUnsavedGuard で番兵を持つ。
  'v8/common-vars-edit/edit.tsx',
  'v8/common-vars-edit/new.tsx',
  'app/webinars/edit/page.tsx',
  'app/webinars/new/page.tsx',
  'components/broadcasts/broadcast-form.tsx',
  'v8/events/edit-form.tsx',
  'v8/events/create.tsx',
  'v8/tags/mark-editor.tsx',
  /* 2026-10-07：src/v8 に一から書いた画面。それぞれ自分で useUnsavedGuard と離脱確認を持つ。 */
  'v8/booking-menus/assign.tsx',
  'v8/booking-menus/menu-form.tsx',
  'v8/booking-menus/settings.tsx',
  'v8/booking-staff/staff-new.tsx',
  'v8/events/create.tsx',
  'v8/mileage/earning-rule-new/create.tsx',
  'v8/nen-campaigns/column-new.tsx',
  'v8/nen-campaigns/edit.tsx',
  'v8/nen-members/lifetime.tsx',
  'v8/nen-members/ranks.tsx',
  'v8/ops/announcement-edit.tsx',
  'v8/reminders/edit.tsx',
  'v8/restaurant/google/posts.tsx',
  'v8/restaurant/google/reviews.tsx',
  'v8/restaurant/reservations/phone.tsx',
  'v8/restaurant/store-new/store-new.tsx',
  'v8/hq-broadcasts/create.tsx',
  'v8/settings/booking-media/screen.tsx',
  'v8/template-edit/asset.tsx',
  'v8/visit-stamps/visit-stamps.tsx',
  'v8/template-edit/message.tsx',
  'v8/webinar-edit/edit.tsx',
  'v8/webinar-edit/new.tsx',
  /*
   * 2026-10-07：src/v8 の分類で、保存していない変更を画面に持つのに番兵が無かったので足した。
   * シナリオ詳細（追従バーの「未保存の変更があります」）・アカウントの乗り換え（保存していない判断の書き換え）・
   * 予約枠と在庫（下の帯で保存する配分と開ける時間）・統括のお問い合わせ（書きかけの件名・内容・画像）。
   */
  'v8/scenario-detail/detail.tsx',
  'v8/accounts-detail/handover.tsx',
  'v8/restaurant/inventory/stock.tsx',
  'v8/restaurant/inventory/rules.tsx',
  'v8/hq/support.tsx',
  'v8/onboarding/individual-quote-inquiry.tsx',
  'v8/hq/support-detail.tsx',
  /* 2026-10-07：src/v8 に一から書いた画面（まとめの取り込みで見張りの対象に入った）。それぞれ自分で useUnsavedGuard と離脱確認を持つ。 */
  'v8/tag-edit/search-edit.tsx',
  'v8/tags/create.tsx',
  'v8/tags/field-editor.tsx',
  'v8/tags/mark-editor.tsx',
  'v8/hq-templates/attributes.tsx',
  'v8/template-edit/rich.tsx',
  'v8/template-edit/rich-video.tsx',
  'v8/templates/carousel.tsx',
  'v8/templates/question-new.tsx',
  'v8/settings/manual-links/screen.tsx',
  'components/shared/form-leave-guard.tsx',
  'v8/restaurant/line-followup/followup-editor.tsx',
  'v8/restaurant/line-followup/reservation-form-editor.tsx',
  'v8/ai-reply/qa-edit-dialog.tsx',
  'app/booking/bookings/new/page.tsx',
  'app/recipes/clone/page.tsx',
  'components/forms/hq-form-definition-editor.tsx',
  'v8/settings/line-notifications/screen.tsx',
  'v8/ops/support.tsx',
] as const

/*
 * dirty を子（pane・部分部品）から親へ報告し、番兵は親が持つ画面。
 * 子は `onDirtyChange` 等で報告するだけで、自分では確認対話を出さない。
 */
const COVERED_BY_PARENT: Record<string, string | readonly string[]> = {
  // メモの未保存状態を画面へ返し、画面の番兵が会話をまたぐ下書きも保護する。
  'v8/inbox-chat/use-inbox-actions.tsx': 'v8/inbox-chat/screen.tsx',
  // 作る手順を窓で出す型。窓は自分では破棄の確かめを出さず、閉じる操作を呼ぶ側の番兵（guarded）へ渡す。
  'components/templates/create-dialog.tsx': 'v8/template-edit/rich.tsx',
  'v8/events/edit.tsx': 'v8/events/edit-form.tsx',
  'v8/restaurant/google/hours-edit-panel.tsx': 'v8/restaurant/google/hours.tsx',
  'components/shared/folder-row-actions.tsx': 'components/shared/folder-add-dialog.tsx',
  // タブ枠は子の名前編集を保持し、確認は子の共通ガードが担当する。
  'v8/tags/list.tsx': 'components/shared/use-inline-detail-guard.tsx',
  'v8/common-vars/list-dialogs.tsx': 'v8/common-vars/list.tsx',
  'v8/templates/list-dialogs.tsx': 'v8/templates/list.tsx',
  // 新規・再開とも、接続の秘密値とスタイルの選択を登録用の番兵に渡す。
  'v8/account-new/register.tsx': 'v8/account-new/registration-unsaved-guard.tsx',
  // 飲食店のフォームと選択中の値は組織画面の番兵へ伝える。
  'v8/restaurant/organization/organization-forms.tsx': 'v8/restaurant/organization/organization.tsx',
  // 統合ユーザーの2つの一覧・詳細は子窓の番兵へ委譲し、履歴とパンくずの切替を連携する。
  'app/users/users-screen.tsx': ['components/merged-person/merged-profile-dialog.tsx', 'components/merged-person/merged-delivery-dialog.tsx'],
  'v8/friends/merged/merged.tsx': ['components/merged-person/merged-profile-dialog.tsx', 'components/merged-person/merged-delivery-dialog.tsx'],
  'v8/friends/merged/person.tsx': ['components/merged-person/merged-profile-dialog.tsx', 'components/merged-person/merged-delivery-dialog.tsx'],
  // 共通アクションの編集値は CreatePage に渡し、型の番兵が離脱を守る。
  'v8/automations/common-action-edit.tsx': 'components/templates/create-page.tsx',
  // 入口は保存状態を持たず、カードの入力と画面離脱は実体の番兵へ委ねる。
  'v8/restaurant/line-followup/line-followup.tsx': 'v8/restaurant/line-followup/followup-board.tsx',
  // 振替の窓はonEditStateで未保存/保存中を親へ返し、Dialogが窓内の破棄を、親の番兵が画面離脱を守る。
  'v8/events/makeup-rule-section.tsx': 'v8/events/edit-form.tsx',
  'v8/onboarding/initial-menu-page.tsx': 'components/templates/create-page.tsx',
  'v8/friend-add/editor-basic-routes.tsx': 'v8/friend-add/editor.tsx',
  'v8/friend-add/editor-message.tsx': 'v8/friend-add/editor.tsx',
  // 登録中のスタッフは親の入力を表示するだけ。入力と離脱確認を持つ親を検査する。
  'v8/booking-staff/phone.tsx': 'v8/booking-staff/staff-new.tsx',
  // U05: state/ref と離脱確認は従来の親が保持する。分割先をその親へ結び直す（対象外の追加ではない）。
  'v8/auto-replies/edit/wizard-load.tsx': 'v8/auto-replies/edit/wizard.tsx',
  'v8/auto-replies/edit/wizard-model.tsx': 'v8/auto-replies/edit/wizard.tsx',
  'v8/auto-replies/edit/wizard-save.tsx': 'v8/auto-replies/edit/wizard.tsx',
  'v8/rich-menus/new/create-audience-step.tsx': 'v8/rich-menus/new/create.tsx',
  'v8/rich-menus/new/create-hydration.tsx': 'v8/rich-menus/new/create.tsx',
  'v8/rich-menus/new/create-image-slots.tsx': 'v8/rich-menus/new/create.tsx',
  'v8/rich-menus/new/create-preview-rail.tsx': 'v8/rich-menus/new/create.tsx',
  'v8/rich-menus/new/create-publish-step.tsx': 'v8/rich-menus/new/create.tsx',
  'components/broadcasts/broadcast-confirm-dialogs.tsx': 'components/broadcasts/broadcast-form.tsx',
  'components/broadcasts/broadcast-persist-draft.tsx': 'components/broadcasts/broadcast-form.tsx',
  'v8/reminders/edit-basics.tsx': 'v8/reminders/edit.tsx',
  'v8/reminders/edit-confirm.tsx': 'v8/reminders/edit.tsx',
  'v8/reminders/edit-messages.tsx': 'v8/reminders/edit.tsx',
  'v8/reminders/edit-schedule.tsx': 'v8/reminders/edit.tsx',
  'v8/common-vars-edit/edit-value-fields.tsx': 'v8/common-vars-edit/edit.tsx',
  // U04: 入力状態と番兵は元の入口が持つ。分割先も親の番兵の検査対象にする（対象外にはしない）。
  'v8/automations/create/automation-dialogs.tsx': 'v8/automations/create/create.tsx',
  'v8/automations/create/use-automation-draft-resume.tsx': 'v8/automations/create/create.tsx',
  'v8/automations/create/use-automation-save.tsx': 'v8/automations/create/create.tsx',
  'v8/scenario-detail/scenario-detail-body.tsx': 'v8/scenario-detail/detail.tsx',
  'v8/scenario-detail/scenario-detail-dialogs.tsx': 'v8/scenario-detail/detail.tsx',
  'v8/scenario-detail/use-scenario-settings.tsx': 'v8/scenario-detail/detail.tsx',
  // 統合後の入力の持ち主。各画面が dirty を型／番兵へ渡す。
  'v8/booking-gap/series-drawer.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/booking-menus/customer-booking.tsx': 'v8/booking-menus/menu-form.tsx',
  'v8/booking-menus/meeting-mode.tsx': 'v8/booking-menus/menu-form.tsx',
  'v8/booking-menus/staff-calendar.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/booking-menus/tabs/staff-tab.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-payments/assignment.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-payments/cancellation.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-payments/menu-deposit.tsx': 'v8/booking-menus/menu-form.tsx',
  'v8/booking-payments/menu-payment.tsx': 'v8/booking-menus/menu-form.tsx',
  'v8/booking-payments/payments-tab.tsx': 'v8/booking-menus/settings.tsx',
  'v8/inbox-chat/routing-drawer.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/restaurant/menu/edit.tsx': 'components/templates/create-page.tsx',

  // ③-2 第3波：作る画面は CreatePage の dirty、編集の引き出しは Drawer の離脱の確認、ランクの段の窓は Dialog が守る。
  'v8/booking-passes/create.tsx': 'components/templates/create-page.tsx',
  'v8/form-edit/content-tab.tsx': 'v8/form-edit/edit.tsx',
  // 動き1：画面のdirtyは型／共通の番兵が守る。
  'v8/emergency/control.tsx': 'components/shared/form-leave-guard.tsx',
  'components/templates/create-page.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/dashboard/dashboard-editor.tsx': 'components/templates/create-page.tsx',
  'v8/hq/settings.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/restaurant/google/settings.tsx': 'components/shared/form-leave-guard.tsx',
  'v8/tag-edit/edit-form.tsx': 'components/templates/create-page.tsx',
  'v8/template-edit/frame.tsx': 'v8/template-edit/message.tsx',
  // リンクの見え方も含め、入力は親のスナップショットへ即時反映する。窓を閉じても残り、離脱は親の番兵が守る。
  'v8/form-edit/appearance-tab.tsx': 'v8/form-edit/edit.tsx',
  // ★V8 版の描画。番兵（useUnsavedGuard）は同じ画面の page.tsx が
  // 共有フック経由で持つ。どちらのテーマでも同じ番兵が効く。
  'app/affiliate-offers/new/page.tsx': 'v8/affiliate-offer-new/create.tsx',
  'app/settings/page.tsx': 'v8/settings/features/screen.tsx',

  // 予約設定V8のタブ分割。書きかけは V8TabEditContext で親へ報告し、
  // 番兵（useUnsavedGuard＋離脱確認）は殻の settings-v8.tsx が持つ。
  // ★V8 予約設定（src/v8/booking-menus）のタブ。書きかけは V8TabEditContext で殻の settings.tsx へ報告し、番兵は殻が持つ。
  'v8/booking-menus/settings-view.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-menus/photos.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-menus/tabs/shared.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-menus/tabs/hours-tab.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-menus/tabs/holidays-tab.tsx': 'v8/booking-menus/settings.tsx',
  'v8/booking-menus/tabs/rules-tab.tsx': 'v8/booking-menus/settings.tsx',
  // お知らせの変更もルールの編集状態へ合流し、設定画面の離脱確認で守る。
  'v8/booking-menus/tabs/notice-templates.tsx': 'v8/booking-menus/settings.tsx',
  // ★V8 ウェビナーの編集（src/v8/webinar-edit）の段。onDirtyChange で edit.tsx へ報告し、番兵は edit.tsx が持つ。
  'v8/webinar-edit/basic.tsx': 'v8/webinar-edit/edit.tsx',
  'v8/webinar-edit/comments.tsx': 'v8/webinar-edit/edit.tsx',
  'v8/webinar-edit/cta.tsx': 'v8/webinar-edit/edit.tsx',
  'v8/webinar-edit/notifications.tsx': 'v8/webinar-edit/edit.tsx',
  'v8/webinar-edit/video.tsx': 'v8/webinar-edit/edit.tsx',
  // 予約設定のタブ。書きかけは V8TabEditContext で殻の settings.tsx へ報告し、番兵は殻が持つ。
  // 割り当て方・メニューごとの支払いは「状態の持ち方」の部品。dirty を返すだけで、番兵は使う側の画面が持つ。
  // 配信の自動応答の編集は、一覧と同じ console.tsx の中で開く。書きかけの有無は親が持ち、番兵は親が持つ。
  'v8/hq-deliveries/auto-reply-editor.tsx': 'v8/hq-deliveries/console.tsx',
  // 作る・直す型（CreatePage）に dirty を渡す画面。離脱の番兵は型が持つ。
  'components/shared/create-page.tsx': 'components/templates/create-page.tsx',
  'components/friend-fields/edit-tag-page-v4.tsx': 'components/templates/create-page.tsx',
  'v8/booking-staff/shifts.tsx': 'components/templates/create-page.tsx',
  'v8/mileage/score-rules.tsx': 'components/templates/create-page.tsx',
  'v8/scenario-first-step/first-step.tsx': 'components/templates/create-page.tsx',
  'v8/scenarios/create.tsx': 'components/templates/create-page.tsx',
  'v8/webhooks/edit.tsx': 'components/templates/create-page.tsx',
  'v8/onboarding/pricing.tsx': 'components/shared/form-leave-guard.tsx',
  // 入口は V8 画面の再 export のみ。番兵は画面本体（screen.tsx）が持つ。
  'app/line-notifications/page.tsx': 'v8/settings/line-notifications/screen.tsx',
  // タグ編集（通常・保管済み）と共通アクション作成は CreatePage の番兵が守る。
  'v8/tag-edit/edit.tsx': 'components/templates/create-page.tsx',
  'v8/automations/common-action-new.tsx': 'components/templates/create-page.tsx',
  // 統括テンプレート作成・編集は画面自身の FormLeaveGuard と子エディタの番兵が守る。
  'v8/hq-templates/console.tsx': 'components/shared/form-leave-guard.tsx',
  // 配る窓は選ぶだけで保存前の入力を持たない。プロジェクトの画面の番兵の中で開く。
  'v8/hq-banners/distribution.tsx': 'v8/hq-banners/project.tsx',
  // 共通の配る窓。選ぶだけで保存前の入力を持たず、開く側（テンプレート・バナー・友だち情報欄と対応マーク）の画面の番兵の中で開く。
  'v8/hq-templates/distribution-window.tsx': ['components/shared/form-leave-guard.tsx', 'v8/hq-banners/project.tsx', 'v8/hq-templates/attributes.tsx'],
}

/*
 * dirty はあるが、画面離脱の番兵を「今は」持たないもの。理由を必ず書く。
 * 番兵を付けられるようになったら EXEMPTIONS から GUARDED へ移す。
 */
const EXEMPTIONS: Record<string, string> = {
  'v8/restaurant/booking-kit/parts.tsx': '共通の予約窓の部品。入力状態は共通Dialogへ渡し、共通の破棄確認が閉じる操作を守る。',
  'v8/restaurant/front-desk/walk-in-dialog.tsx': 'ウォークインの窓内だけの入力。共通Dialogのdirtyと破棄確認が閉じる操作を守る。',
  'v8/restaurant/reservations/dialogs.tsx': '予約の編集窓。選択状態はRsDialogを通じて共通Dialogの破棄確認へ渡す。',
