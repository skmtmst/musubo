# 右欄の開閉ボタンをなくす（PR #486・12-12追加指示）

広い幅で右欄の上にあった［プレビューを隠す］と、隠した後の［プレビューを見る］を共通部品から撤去し、プレビューを常時表示する。以前の非表示の保存値があるブラウザーでも表示する。

## 共通部品で直した範囲

| 持ち主 | 利用範囲 | 変更 |
| --- | --- | --- |
| `PreviewAside` | 下の4か所が描くすべての右欄 | 開閉状態・保存値の参照・ボタン行を撤去。内容の入れ物を先頭にし、ボタン1行とその間隔を詰める |
| `CreatePage` | 一斉配信、リッチメニュー（店・統括）、シナリオ、自動応答、リマインダ、統括などの作成・編集・確認 | 題の行の復帰ボタンを撤去。右欄は常時表示 |
| `CreateDialog` | 一覧から開くテンプレートの各形式の作成・編集の窓 | 同上。右欄を持たない閲覧窓には何も増やさない |
| `TemplateEditFrame` | テキスト、リッチメッセージ、リッチビデオ、クーポン、画像等の編集 | ページの復帰ボタンを撤去。窓は上の共通型に任せる |
| 来店スタンプ | ［カードの設定］のお客さま画面の見本 | 同じ共通右欄を使い、題の行の復帰ボタンを撤去 |

余白・枠の寸法は画面ごとに上書きせず、開閉ボタンを置いていた行そのものをなくした。スマホの短い枠と、器・中身を同じ倍率で収める仕組みは前の変更を維持する。

## 残す入口と対象外

- 白い板が1100px未満で右欄を畳むページは、［プレビューを見る］で別の窓へ開く入口が必要。この入口をなくすと見本を確認できなくなるため、`PreviewLauncher` と今の畳む決まりを維持する。
- 作成・編集の窓（`CreateDialog`）は、既存どおり画面幅720px以下で右欄を畳み、同じ入口から開く。1100pxのページの判定とは別の既存の決まり。
- 一斉配信の詳細などの `DetailColumns` の狭幅の入口、一斉配信の狭幅レール、画面固有の狭幅用プレビュー窓も維持する。広幅の非表示切り替えとは役割が違う。
- テンプレート一覧などの引き出し、通常の詳細は広幅の開閉ボタンを使っていないため変更なし。画像・動画ファイルを確認する［プレビューを見る］も別の機能なので変更なし。

## 全呼び出し元

共通型と右欄の直接の利用は67か所・63ファイル。実際に右欄がある手順・条件だけが対象で、`preview` が空の状態には右欄を増やさない。下の入口はimportと遅延読み込みを辿った候補で、表示条件や共有の選択窓を含む。完全な機械一覧は写真フォルダの `inventory.tsv`・`inventory.json`。

| 呼び出し元 | 型・共通部品 | 関連する入口 |
| --- | --- | --- |
| `apps/web/src/app/analytics/reports/new/page.tsx` | CreatePage | `/analytics/reports/new` |
| `apps/web/src/components/shared/create-page.tsx` | CreatePage | `/booking/menus/new`, `/booking/staff/new`, `/broadcasts`, `/broadcasts/new`, `/common-actions/new`, `/contents/vars/new`, `/coupons/edit`, `/hq/banners`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/inflow-links/new`, `/line-notifications/operator/new`, `/mileage/earning-rules/new`, `/mileage/rewards/edit`, `/nen-campaigns/columns/new`, `/ops/announcements/new`, `/ops/tenants`, `/pools/new`, `/staff/new`, `/tags/marks/edit`, `/tags/marks/new`, `/templates/carousel`, `/templates/edit`, `/webhooks/edit`, `/webhooks/new`, `/webinars/new` |
| `apps/web/src/components/templates/create-dialog.tsx` | PreviewAside | `/accounts`, `/accounts/detail`, `/accounts/handover`, `/affiliate-offers/new`, `/affiliates`, `/affiliates/new`, `/analytics`, `/analytics/reports/new`, `/auto-replies`, `/auto-replies/edit`, `/auto-replies/runs`, `/automations`, `/automations/drafts`, `/automations/new`, `/automations/runs`, `/broadcasts`, `/broadcasts/detail`, `/broadcasts/new`, `/broadcasts/reserved`, `/common-actions`, `/common-actions/edit`, `/common-actions/new`, `/common-actions/versions`, `/contents`, `/contents/vars`, `/contents/vars/edit`, `/contents/vars/new`, `/conversions/edit`, `/conversions/new`, `/coupons`, `/coupons/edit`, `/ec-commerce`, `/ec-commerce/identity-candidates`, `/emergency`, `/events`, `/events/bookings`, `/events/change-review`, `/events/edit`, `/events/new`, `/events/preview`, `/form-submissions`, `/form-submissions/edit`, `/form-submissions/responses`, `/friend-add-settings`, `/friend-add-settings/publish`, `/friend-add-settings/runs`, `/friends`, `/friends/detail`, `/friends/identity-candidates`, `/getting-started`, `/hq`, `/hq/attention`, `/hq/banners`, `/hq/banners/project`, `/hq/billing`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/members`, `/hq/onboarding/pricing`, `/hq/rich-menus`, `/hq/settings`, `/hq/store-comparison`, `/hq/support`, `/hq/support/detail`, `/hq/templates`, `/hq/templates/starter-sets`, `/inflow-links`, `/inflow-links/detail`, `/inflow-links/edit`, `/inflow-links/new`, `/line-notifications`, `/m`, `/m/chats`, `/m/more`, `/m/today`, `/m/todo`, `/mileage`, `/mileage/earning-rules/new`, `/mileage/friends/detail`, `/mileage/rewards/edit`, `/nen-campaigns`, `/nen-campaigns/columns/new`, `/nen-campaigns/edit`, `/nen-members`, `/nen/health`, `/nen/members`, `/nen/pets`, `/notifications`, `/ops/announcements/new`, `/ops/tenants`, `/pools`, `/pools/new`, `/reminders`, `/reminders/edit`, `/reminders/new`, `/restaurant-test/dashboard`, `/restaurant-test/reservations`, `/restaurant-test/reservations/waitlist`, `/rich-menus`, `/rich-menus/connections`, `/rich-menus/edit`, `/rich-menus/new`, `/rich-menus/sample`, `/scenarios`, `/scenarios/detail`, `/scenarios/first-step`, `/scenarios/mode`, `/scenarios/new`, `/scenarios/results`, `/search-console`, `/settings`, `/settings/booking-media`, `/settings/delivery`, `/settings/file-scan`, `/settings/manual-links`, `/settings/sns`, `/staff`, `/staff/edit`, `/tags`, `/tags/edit`, `/tags/fields/edit`, `/tags/fields/migrate`, `/tags/fields/new`, `/tags/folders/new`, `/tags/marks/edit`, `/tags/marks/new`, `/tags/new`, `/tags/searches/edit`, `/templates`, `/templates/carousel`, `/templates/edit`, `/templates/questions/new`, `/visit-stamps`, `/webhooks`, `/webhooks/ai-log`, `/webhooks/new`, `/webinars`, `/webinars/edit`, `/webinars/new` |
| `apps/web/src/components/templates/create-page.tsx` | PreviewAside | `/accounts`, `/accounts/detail`, `/accounts/handover`, `/accounts/new`, `/affiliate-offers/new`, `/affiliates`, `/affiliates/new`, `/analytics`, `/analytics/reports/new`, `/auto-replies`, `/auto-replies/edit`, `/auto-replies/runs`, `/automations`, `/automations/drafts`, `/automations/new`, `/automations/runs`, `/booking/menus`, `/booking/menus/new`, `/booking/menus/staff`, `/booking/passes/new`, `/booking/staff/new`, `/booking/staff/shifts`, `/broadcasts`, `/broadcasts/detail`, `/broadcasts/new`, `/broadcasts/reserved`, `/common-actions`, `/common-actions/edit`, `/common-actions/new`, `/common-actions/versions`, `/contents`, `/contents/vars`, `/contents/vars/edit`, `/contents/vars/new`, `/conversions/edit`, `/conversions/new`, `/coupons`, `/coupons/edit`, `/ec-commerce`, `/ec-commerce/identity-candidates`, `/emergency`, `/events`, `/events/bookings`, `/events/change-review`, `/events/edit`, `/events/new`, `/events/preview`, `/form-submissions`, `/form-submissions/edit`, `/form-submissions/responses`, `/friend-add-settings`, `/friend-add-settings/publish`, `/friend-add-settings/runs`, `/friends`, `/friends/detail`, `/friends/identity-candidates`, `/getting-started`, `/getting-started/rich-menu`, `/hq`, `/hq/attention`, `/hq/banners`, `/hq/banners/project`, `/hq/billing`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/members`, `/hq/onboarding/pricing`, `/hq/rich-menus`, `/hq/settings`, `/hq/store-comparison`, `/hq/support`, `/hq/support/detail`, `/hq/templates`, `/hq/templates/starter-sets`, `/inflow-links`, `/inflow-links/detail`, `/inflow-links/edit`, `/inflow-links/new`, `/line-notifications`, `/line-notifications/operator/new`, `/m`, `/m/chats`, `/m/more`, `/m/today`, `/m/todo`, `/mileage`, `/mileage/earning-rules/new`, `/mileage/friends/detail`, `/mileage/rewards/edit`, `/mileage/score-rules`, `/nen-campaigns`, `/nen-campaigns/columns/new`, `/nen-campaigns/edit`, `/nen-members`, `/nen/health`, `/nen/members`, `/nen/pets`, `/notifications`, `/ops/announcements/new`, `/ops/tenants`, `/pools`, `/pools/new`, `/reminders`, `/reminders/edit`, `/reminders/new`, `/restaurant-test/dashboard`, `/restaurant-test/menu/edit`, `/restaurant-test/reservations`, `/restaurant-test/reservations/waitlist`, `/rich-menus`, `/rich-menus/connections`, `/rich-menus/edit`, `/rich-menus/new`, `/rich-menus/sample`, `/scenarios`, `/scenarios/detail`, `/scenarios/first-step`, `/scenarios/mode`, `/scenarios/new`, `/scenarios/results`, `/search-console`, `/settings`, `/settings/booking-media`, `/settings/delivery`, `/settings/file-scan`, `/settings/manual-links`, `/settings/sns`, `/staff`, `/staff/edit`, `/staff/new`, `/tags`, `/tags/edit`, `/tags/fields/edit`, `/tags/fields/migrate`, `/tags/fields/new`, `/tags/folders/new`, `/tags/marks/edit`, `/tags/marks/new`, `/tags/new`, `/tags/searches/edit`, `/templates`, `/templates/carousel`, `/templates/detail`, `/templates/edit`, `/templates/questions/new`, `/visit-stamps`, `/webhooks`, `/webhooks/ai-log`, `/webhooks/edit`, `/webhooks/new`, `/webinars`, `/webinars/edit`, `/webinars/new` |
| `apps/web/src/v8/affiliate-offer-new/create.tsx` | CreatePage | `/affiliate-offers/new` |
| `apps/web/src/v8/affiliates/create.tsx` | CreatePage | `/affiliates/new` |
| `apps/web/src/v8/auto-replies/edit/wizard.tsx` | CreatePage | `/auto-replies/edit` |
| `apps/web/src/v8/automations/common-action-edit.tsx` | CreatePage | `/common-actions/edit` |
| `apps/web/src/v8/automations/common-action-new.tsx` | CreatePage | `/common-actions/new` |
| `apps/web/src/v8/automations/create/create.tsx` | CreatePage | `/automations/drafts`, `/automations/new` |
| `apps/web/src/v8/booking-menus/menu-form.tsx` | CreatePage | `/booking/menus/new` |
| `apps/web/src/v8/booking-menus/menu-settings-page.tsx` | CreatePage |  |
| `apps/web/src/v8/booking-menus/settings-view.tsx` | CreatePage | `/booking/menus` |
| `apps/web/src/v8/booking-staff/shifts.tsx` | CreatePage | `/booking/staff/shifts` |
| `apps/web/src/v8/booking-staff/staff-new.tsx` | CreatePage | `/booking/staff/new` |
| `apps/web/src/v8/common-vars-edit/edit.tsx` | CreatePage | `/contents/vars/edit` |
| `apps/web/src/v8/common-vars-edit/new.tsx` | CreatePage | `/contents/vars/new` |
| `apps/web/src/v8/conversions/create.tsx` | CreatePage | `/affiliates`, `/conversions/new` |
| `apps/web/src/v8/events/change-review.tsx` | CreatePage | `/events/change-review`, `/restaurant-test/dashboard` |
| `apps/web/src/v8/events/create.tsx` | CreatePage | `/events/new`, `/restaurant-test/dashboard` |
| `apps/web/src/v8/form-edit/edit.tsx` | CreatePage | `/form-submissions/edit`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates` |
| `apps/web/src/v8/friend-add-publish/publish.tsx` | CreatePage | `/friend-add-settings/publish` |
| `apps/web/src/v8/friend-add/editor.tsx` | CreatePage | `/friend-add-settings` |
| `apps/web/src/v8/hq-broadcasts/create.tsx` | CreatePage | `/hq/broadcasts/new` |
| `apps/web/src/v8/hq-deliveries/auto-reply-editor.tsx` | CreatePage | `/hq/templates` |
| `apps/web/src/v8/inflow-links/new/create.tsx` | CreatePage | `/inflow-links/new` |
| `apps/web/src/v8/mileage/earning-rule-new/create.tsx` | CreatePage | `/mileage/earning-rules/new` |
| `apps/web/src/v8/mileage/reward-edit.tsx` | CreatePage | `/mileage/rewards/edit` |
| `apps/web/src/v8/mileage/score-rules.tsx` | CreatePage | `/mileage/score-rules` |
| `apps/web/src/v8/nen-campaigns/column-new.tsx` | CreatePage | `/nen-campaigns/columns/new` |
| `apps/web/src/v8/nen-campaigns/edit.tsx` | CreatePage | `/nen-campaigns/edit` |
| `apps/web/src/v8/onboarding/initial-menu-page.tsx` | CreatePage | `/accounts/new`, `/getting-started/rich-menu` |
| `apps/web/src/v8/reminders/edit-basics.tsx` | CreatePage | `/reminders/edit` |
| `apps/web/src/v8/reminders/edit-confirm.tsx` | CreatePage | `/reminders/edit` |
| `apps/web/src/v8/reminders/edit-messages.tsx` | CreatePage | `/reminders/edit` |
| `apps/web/src/v8/reminders/edit-schedule.tsx` | CreatePage | `/reminders/edit` |
| `apps/web/src/v8/reminders/edit.tsx` | CreatePage | `/reminders/edit` |
| `apps/web/src/v8/reminders/new/new.tsx` | CreatePage | `/reminders/new` |
| `apps/web/src/v8/restaurant/menu/edit.tsx` | CreatePage | `/restaurant-test/menu/edit` |
| `apps/web/src/v8/restaurant/reservations/phone.tsx` | CreatePage | `/restaurant-test/dashboard`, `/restaurant-test/reservations` |
| `apps/web/src/v8/rich-menus/new/create.tsx` | CreatePage | `/hq/rich-menus`, `/rich-menus/edit`, `/rich-menus/new` |
| `apps/web/src/v8/scenario-first-step/first-step.tsx` | CreatePage | `/scenarios/first-step` |
| `apps/web/src/v8/tag-edit/edit-form.tsx` | CreatePage | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/tags/edit` |
| `apps/web/src/v8/tag-edit/search-edit.tsx` | CreatePage | `/tags/searches/edit` |
| `apps/web/src/v8/tags/create.tsx` | CreatePage | `/tags/new` |
| `apps/web/src/v8/tags/mark-editor.tsx` | CreatePage | `/tags/marks/edit`, `/tags/marks/new` |
| `apps/web/src/v8/template-detail/detail.tsx` | CreatePage | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/detail` |
| `apps/web/src/v8/template-edit/asset.tsx` | TemplateEditFrame | `/coupons/edit`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/frame.tsx` | CreateDialog, PreviewAside | `/broadcasts`, `/broadcasts/new`, `/coupons/edit`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/carousel`, `/templates/edit`, `/templates/questions/new` |
| `apps/web/src/v8/template-edit/message.tsx` | TemplateEditFrame | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/rich-video.tsx` | TemplateEditFrame | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/rich.tsx` | TemplateEditFrame | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/stored-asset-editor.tsx` | TemplateEditFrame | `/coupons/edit`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/templates/carousel.tsx` | TemplateEditFrame | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/carousel` |
| `apps/web/src/v8/templates/question-new.tsx` | TemplateEditFrame | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/questions/new` |
| `apps/web/src/v8/visit-stamps/visit-stamps.tsx` | PreviewAside | `/visit-stamps` |
| `apps/web/src/v8/webhooks/create.tsx` | CreatePage | `/webhooks/new` |
| `apps/web/src/v8/webinar-edit/basic.tsx` | CreatePage | `/webinars/edit` |
| `apps/web/src/v8/webinar-edit/cta.tsx` | CreatePage | `/webinars/edit` |
| `apps/web/src/v8/webinar-edit/new.tsx` | CreatePage | `/webinars/new` |
| `apps/web/src/v8/webinar-edit/notifications.tsx` | CreatePage | `/webinars/edit` |
| `apps/web/src/v8/webinar-edit/review.tsx` | CreatePage | `/webinars/edit` |
| `apps/web/src/v8/webinar-edit/video.tsx` | CreatePage | `/webinars/edit` |

## 試験・写真・引き継ぎ

- 旧い非表示設定があっても常時表示、別タブの変更で畳まない、ボタンの空行を残さない、入力の変更が右欄と狭幅の窓へ反映する試験へ更新。修正前は5件失敗することを確認した。
- 保存・入力更新・読み込み失敗・プレビュー内容の切替・狭幅で窓を開く動きの試験を維持。関連44ファイル・394件合格。全件試験は回さない。
- 写真：`~/lh-work/design/v8/review/req-1209/next-1212/preview-always-1212/`。代表6画面＋来店スタンプを1280×800・1440×900・1152×720で撮影。以前に隠した設定を入れた状態でも見えることを確認する。
- `../pen-proposals/E12.png` は並び順・短いスマホ・開閉ボタン撤去を含めた比較へ更新。前の短い枠だけの比較も写真フォルダへ保存する。
- 検査の終了コード・写真座標・レビューは写真フォルダの `verification.md`・`gates.json`・`after/results.json`・`review.md` に保存する。
- 見た目の変更。Penの承認と統合は司令塔へ引き継ぐ。Pen・push・PR作成・DB更新・配備は行わない。

最終確認：21枚すべてでプレビュー全体を表示し、旧い開閉ボタン行0件・横はみ出し0件。型・lint・ビルド・文書・差分検査は終了コード0、patternの新しい候補0件・未許可0件。Gemini Neon再レビューは指摘0件。

W3統合時の補足：#478のリッチメニューは店・統括とも1ページ（CreatePage）。作成窓の720px判定はリッチメニューには使わず、白い板1100px未満でプレビューを窓へ開く。[競合解消の記録](preview-first-on-w3-1212.md)。
