# 短いスマホの見本を全画面で使う（PR #486・追加指示）

12-12追加：[右欄の高さを内容に合わせる変更](preview-grow-1212.md)により、短い枠は下限として保ち、右欄では見える範囲まで縦に伸ばす。以下は短い枠へ統一した時点の対象一覧と検証記録。

12-11オーナー指示。「テンプレート一覧の右の引き出し」の短い枠を、作成・編集・詳細・引き出し・統括にも適用する。枠だけを詰めず、中の帯・文字・吹き出し・メニューも同じ倍率で収める。

## 基本部品と利用範囲

| 系統 | 基本部品 | 利用する画面・共通の見本 |
| --- | --- | --- |
| LINEの会話 | `components/shared/line-preview.tsx` | 一斉配信、テンプレート（テキスト・カード・カルーセル・質問・リッチメッセージ・リッチビデオ）、リッチメニュー、自動応答、リマインダ、シナリオ、友だち追加時、流入経路、共通情報、統括の配信・ひな形、クーポン、ウェビナー、マイル、店舗向け通知、然の配信、飲食店フォロー、ECの自動LINE、初期設定の見本 |
| お客さまの画面 | `components/shared/liff-phone-frame.tsx` | 回答フォーム・リサーチ、予約メニュー・予約スタッフ・勤務時間の設定・予約の日時選択、お客さま画面の見た目設定、来店スタンプ・履歴、飲食店の予約回答フォーム、初期設定の体験画面 |
| 上の部品を呼ぶもの | `MessagePhonePreview`・`CouponPreview`・`FormPhone`・予約の `PhoneStaffStep` など | 一覧の右引き出し、詳細、各形式の本文と失敗表示を作る。スマホの外枠と縮小は基本部品へ任せる |

実測した基準の枠は330×410px、一覧の引き出しの表示は326×約405px。表示幅の上限もこの326pxへそろえ、必要な場合だけ高さに合わせて器全体を縮小する。

実際に枠を描く部品は2つ。上の部品を呼ぶ画面・形式ごとの見本はいくつかあるが、別の寸法は定義しない。LIFFの実際のお客さま画面そのものを縮める変更ではなく、管理画面に置くスマホの見本が対象。

全利用箇所は基本部品の直接呼び出し62か所・56ファイル。全利用箇所の一覧は、直接のJSX呼び出しと画面入口からのimport経路を調べて `~/lh-work/design/v8/review/req-1209/next-1212/preview-size-1211/inventory.tsv`・`inventory.json` に保存する。入口の関連には表示条件が異なる手順・権限・統括用の呼び出しも含む。

## 共通化したこと

- LINE・お客さま画面とも、同じ寸法の短い枠を既定にする。以前の `compact={false}` が残っていても長い枠へ戻さない。
- 枠の寸法の正本は `components/shared/phone-preview-tokens.css`。中の時計・上の帯・本文・画像・メニューを含めて、共通 `PhonePreviewScale` が同じ倍率で縮める。
- `usePhonePreviewScale` が列の幅と、画面や親のスクロール領域で見える下端を測る。ウィンドウの変更・欄の開閉・周囲のサイズ変更でも測り直す。大きく引き伸ばさない。スクロールで見やすい位置へ移ったときは縮小を戻し、下端へ近づくたびには縮めない。
- 作成窓の固定倍率や右欄側の追加倍率は、共通の短い枠へ二重適用しない。クーポンの高さ調整も、共通の枠自身が調整する。
- 詳細の狭い板は、今までどおり本文の下へ開く。開いた直後に共通型が見本の位置へ合わせ、利用者が手で送らなくても枠の全体を確認できるようにする。
- 長い本文・カルーセル・リッチメッセージなどは、トークの中だけを送って見る。枠を送る必要はない。メニューの帯と下端は枠の中に残す。
- プレビューの中身の切替・読み込み失敗・再読み込みは維持する。12-12追加指示で、広い幅の隠す／見るを撤去して常時表示にした。狭幅で別の窓へ開く入口は維持する。予約日時の見本は中身の領域をスクロールできるままにする。
- スタイル体験のスマホも共通寸法を使う。右に並ぶ業務画面の舞台高は従来の690pxを保ち、スマホの高さと分離する。この部品は現在の本番画面からの直接呼び出しがなく、専用ブラウザ試験で確認する。

## 検証と写真

- 作業枝は `codex/kenta-preview-first-1211`。開始時に `git pull --no-rebase origin codex/kenta-preview-first-1211` を実行し、`c26d2451c2b376dcf43052f6d201b650eafbb1ac` から継続。originは `skmtmst/musubo`。
- 「どちらの基本部品も短い枠で、過去の長い指定へ戻らない」試験を追加し、直す前に3件が失敗することを確認。
- 関連試験・型・lint・ビルド・pattern・文書・差分を検査。全件試験は回さない。レビューはGemini Neon。
- 写真：`~/lh-work/design/v8/review/req-1209/next-1212/preview-size-1211/`。代表6画面を1280×800・1440×900・1152×720で変更前後に撮る。座標JSONで見本の下端と親の切れる位置も確認する。
- 比較：`~/lh-work/design/v8/review/req-1209/next-1212/pen-proposals/E12.png` を更新。並び順とサイズ変更の両方を確認できるよう、前回の変更前写真も保存する。
- 見た目の変更として、設計の承認と統合は司令塔へ引き継ぐ。Pen操作・push・PR作成・DB更新・配備はしない。

## 最終確認の記録

- 関連試験は38ファイル・193件合格。並び順、開閉、プレビュー切替、権限、取得失敗・再読み込みの試験を維持し、縮小ループとスクロール後の復帰、引き出しの高さ判定の回帰試験を追加した。
- 型・ビルド・lint・文書・差分検査は終了コード0。lintは既存の警告のみ。pattern監査は新しい候補0件・未許可0件。
- 修正版の18枚は全枠表示・横はみ出しなし・30フレームの高さ変動1px以下。長文・Flexの内部スクロール、予約iframe、取得失敗時の再読み込みを3サイズで確認。体験画面の右2画面も切れないことを専用ブラウザ試験で確認。
- 独立レビュー：Gemini Neon。重大・高・中の指摘0件。実ブラウザと最終検査の合格を条件にコミット可。
- 写真と座標の計測結果・各検査の終了コード・レビュー全文は、写真フォルダの `verification.md`・`after/results.json`・`logs/`・`review.md` に保存する。
- 比較画像は上から「テンプレート一覧の引き出し」「一斉配信の詳細」「メッセージ編集」「リッチメニュー編集」「自動応答編集」「リマインダ編集」。左側の5画面は並び順の変更前、引き出しは今回の変更前の基準画像。出典は `E12-sources.json`。

## 枠の呼び出し元（全ファイル）

画面入口の列は、通常のimportと遅延読み込みの両方を辿った一覧。共有の選択窓など、状態によってだけ出るものも含む。

| 呼び出し元 | 系統・箇所数 | 関連する画面入口 |
| --- | --- | --- |
| `apps/web/src/app/booking/bookings/new/page.tsx` | LINE・2 | `/booking/bookings/new` |
| `apps/web/src/app/mileage/earning-rules/edit/v8-earning-rule-edit.tsx` | LINE・1 | `/mileage/earning-rules/edit` |
| `apps/web/src/components/broadcasts/broadcast-form.tsx` | LINE・1 | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new` |
| `apps/web/src/components/broadcasts/broadcast-preview-rail.tsx` | LINE・1 | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new` |
| `apps/web/src/components/scenarios/step-preview.tsx` | LINE・1 | `/auto-replies/edit`, `/scenarios/detail` |
| `apps/web/src/components/shared/coupon-preview.tsx` | LINE・1 | `/coupons/edit`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/components/shared/customer-booking-preview.tsx` | LIFF・1 | `/settings/customer-look` |
| `apps/web/src/components/shared/customer-look-preview.tsx` | LIFF・1 | `/settings/customer-look` |
| `apps/web/src/components/shared/entity-picker-sources.tsx` | LINE・1 | `/accounts`, `/accounts/detail`, `/accounts/handover`, `/accounts/new`, `/affiliate-offers/new`, `/affiliates`, `/affiliates/new`, `/analytics`, `/analytics/reports/new`, `/auto-replies`, `/auto-replies/edit`, `/auto-replies/runs`, `/automations`, `/automations/drafts`, `/automations/new`, `/automations/runs`, `/booking/bookings`, `/booking/bookings/detail`, `/booking/bookings/new`, `/booking/menus`, `/booking/menus/new`, `/booking/menus/staff`, `/booking/staff`, `/booking/staff/new`, `/booking/staff/shifts`, `/broadcasts`, `/broadcasts/detail`, `/broadcasts/new`, `/broadcasts/reserved`, `/chats`, `/common-actions`, `/common-actions/edit`, `/common-actions/new`, `/common-actions/versions`, `/contents`, `/contents/vars`, `/contents/vars/edit`, `/contents/vars/new`, `/conversions/edit`, `/conversions/new`, `/coupons`, `/coupons/edit`, `/ec-commerce`, `/ec-commerce/identity-candidates`, `/emergency`, `/events`, `/events/bookings`, `/events/change-review`, `/events/edit`, `/events/new`, `/events/preview`, `/form-submissions`, `/form-submissions/edit`, `/form-submissions/responses`, `/friend-add-settings`, `/friend-add-settings/publish`, `/friend-add-settings/runs`, `/friends`, `/friends/detail`, `/friends/identity-candidates`, `/friends/migrations`, `/getting-started`, `/getting-started/rich-menu`, `/health`, `/hq`, `/hq/attention`, `/hq/banners`, `/hq/banners/project`, `/hq/billing`, `/hq/broadcasts`, `/hq/broadcasts/detail`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/members`, `/hq/onboarding/pricing`, `/hq/rich-menus`, `/hq/settings`, `/hq/store-comparison`, `/hq/support`, `/hq/support/detail`, `/hq/templates`, `/hq/templates/starter-sets`, `/inflow-links`, `/inflow-links/detail`, `/inflow-links/edit`, `/inflow-links/new`, `/line-notifications`, `/line-notifications/operator/new`, `/m`, `/m/chats`, `/m/more`, `/m/today`, `/m/todo`, `/mileage`, `/mileage/earning-rules/edit`, `/mileage/earning-rules/new`, `/mileage/friends/detail`, `/mileage/rewards/edit`, `/nen-campaigns`, `/nen-campaigns/columns/new`, `/nen-campaigns/edit`, `/nen-members`, `/nen/health`, `/nen/members`, `/nen/pets`, `/notifications`, `/ops/announcements/new`, `/ops/applications/detail`, `/ops/dashboard`, `/ops/members`, `/ops/support`, `/ops/tenants`, `/pools`, `/pools/new`, `/reminders`, `/reminders/detail`, `/reminders/edit`, `/reminders/new`, `/restaurant-test/approvals`, `/restaurant-test/close-tasks`, `/restaurant-test/dashboard`, `/restaurant-test/delivery`, `/restaurant-test/google`, `/restaurant-test/inventory`, `/restaurant-test/line-followup`, `/restaurant-test/menu`, `/restaurant-test/menu/edit`, `/restaurant-test/organization`, `/restaurant-test/reservations`, `/restaurant-test/reservations/waitlist`, `/restaurant-test/tables`, `/rich-menus`, `/rich-menus/connections`, `/rich-menus/edit`, `/rich-menus/new`, `/rich-menus/sample`, `/scenarios`, `/scenarios/detail`, `/scenarios/first-step`, `/scenarios/mode`, `/scenarios/new`, `/scenarios/results`, `/search-console`, `/settings`, `/settings/booking-media`, `/settings/customer-look`, `/settings/delivery`, `/settings/file-scan`, `/settings/google-hours`, `/settings/manual-links`, `/settings/sns`, `/staff`, `/staff/edit`, `/tags`, `/tags/edit`, `/tags/fields/edit`, `/tags/fields/migrate`, `/tags/fields/new`, `/tags/folders/new`, `/tags/marks/edit`, `/tags/marks/new`, `/tags/new`, `/tags/searches/edit`, `/templates`, `/templates/carousel`, `/templates/edit`, `/templates/questions/new`, `/users`, `/visit-stamps`, `/visual-qa/heading-band`, `/webhooks`, `/webhooks/ai-log`, `/webhooks/new`, `/webinars`, `/webinars/edit`, `/webinars/new` |
| `apps/web/src/components/shared/message-phone-preview.tsx` | LINE・1 | `/auto-replies`, `/booking/menus`, `/booking/menus/staff`, `/broadcasts`, `/broadcasts/detail`, `/broadcasts/reserved`, `/hq/broadcasts/detail`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/hq/templates/starter-sets`, `/templates`, `/templates/edit` |
| `apps/web/src/components/templates/message-template-editor.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/auto-replies/edit/wizard-preview.tsx` | LINE・4 | `/auto-replies/edit` |
| `apps/web/src/v8/booking-menus/liff-phone.tsx` | LIFF・1 | `/accounts/new`, `/booking/menus`, `/booking/menus/new`, `/booking/menus/staff`, `/ops/dashboard`, `/restaurant-test/dashboard`, `/restaurant-test/reservations` |
| `apps/web/src/v8/booking-staff/phone.tsx` | LIFF・1 | `/booking/staff/new`, `/booking/staff/shifts` |
| `apps/web/src/v8/common-vars-edit/edit.tsx` | LINE・1 | `/contents/vars/edit` |
| `apps/web/src/v8/common-vars-edit/new.tsx` | LINE・1 | `/contents/vars/new` |
| `apps/web/src/v8/ec-auto-line/edit-drawer.tsx` | LINE・1 | `/ec-commerce`, `/ec-commerce/identity-candidates` |
| `apps/web/src/v8/form-edit/phone.tsx` | LIFF・1 | `/accounts`, `/accounts/detail`, `/accounts/handover`, `/accounts/new`, `/affiliate-offers/new`, `/affiliates`, `/affiliates/new`, `/analytics`, `/analytics/reports/new`, `/auto-replies`, `/auto-replies/edit`, `/auto-replies/runs`, `/automations`, `/automations/drafts`, `/automations/new`, `/automations/runs`, `/booking/bookings`, `/booking/bookings/detail`, `/booking/bookings/new`, `/booking/menus`, `/booking/menus/new`, `/booking/menus/staff`, `/booking/staff`, `/booking/staff/new`, `/booking/staff/shifts`, `/broadcasts`, `/broadcasts/detail`, `/broadcasts/new`, `/broadcasts/reserved`, `/chats`, `/common-actions`, `/common-actions/edit`, `/common-actions/new`, `/common-actions/versions`, `/contents`, `/contents/vars`, `/contents/vars/edit`, `/contents/vars/new`, `/conversions/edit`, `/conversions/new`, `/coupons`, `/coupons/edit`, `/ec-commerce`, `/ec-commerce/identity-candidates`, `/emergency`, `/events`, `/events/bookings`, `/events/change-review`, `/events/edit`, `/events/new`, `/events/preview`, `/form-submissions`, `/form-submissions/edit`, `/form-submissions/responses`, `/friend-add-settings`, `/friend-add-settings/publish`, `/friend-add-settings/runs`, `/friends`, `/friends/detail`, `/friends/identity-candidates`, `/friends/migrations`, `/getting-started`, `/getting-started/rich-menu`, `/health`, `/hq`, `/hq/attention`, `/hq/banners`, `/hq/banners/project`, `/hq/billing`, `/hq/broadcasts`, `/hq/broadcasts/detail`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/members`, `/hq/onboarding/pricing`, `/hq/rich-menus`, `/hq/settings`, `/hq/store-comparison`, `/hq/support`, `/hq/support/detail`, `/hq/templates`, `/hq/templates/starter-sets`, `/inflow-links`, `/inflow-links/detail`, `/inflow-links/edit`, `/inflow-links/new`, `/line-notifications`, `/line-notifications/operator/new`, `/m`, `/m/chats`, `/m/more`, `/m/today`, `/m/todo`, `/mileage`, `/mileage/earning-rules/edit`, `/mileage/earning-rules/new`, `/mileage/friends/detail`, `/mileage/rewards/edit`, `/nen-campaigns`, `/nen-campaigns/columns/new`, `/nen-campaigns/edit`, `/nen-members`, `/nen/health`, `/nen/members`, `/nen/pets`, `/notifications`, `/ops/announcements/new`, `/ops/applications/detail`, `/ops/dashboard`, `/ops/members`, `/ops/support`, `/ops/tenants`, `/pools`, `/pools/new`, `/reminders`, `/reminders/detail`, `/reminders/edit`, `/reminders/new`, `/restaurant-test/approvals`, `/restaurant-test/close-tasks`, `/restaurant-test/dashboard`, `/restaurant-test/delivery`, `/restaurant-test/google`, `/restaurant-test/inventory`, `/restaurant-test/line-followup`, `/restaurant-test/menu`, `/restaurant-test/menu/edit`, `/restaurant-test/organization`, `/restaurant-test/reservations`, `/restaurant-test/reservations/waitlist`, `/restaurant-test/tables`, `/rich-menus`, `/rich-menus/connections`, `/rich-menus/edit`, `/rich-menus/new`, `/rich-menus/sample`, `/scenarios`, `/scenarios/detail`, `/scenarios/first-step`, `/scenarios/mode`, `/scenarios/new`, `/scenarios/results`, `/search-console`, `/settings`, `/settings/booking-media`, `/settings/customer-look`, `/settings/delivery`, `/settings/file-scan`, `/settings/google-hours`, `/settings/manual-links`, `/settings/sns`, `/staff`, `/staff/edit`, `/tags`, `/tags/edit`, `/tags/fields/edit`, `/tags/fields/migrate`, `/tags/fields/new`, `/tags/folders/new`, `/tags/marks/edit`, `/tags/marks/new`, `/tags/new`, `/tags/searches/edit`, `/templates`, `/templates/carousel`, `/templates/edit`, `/templates/questions/new`, `/users`, `/visit-stamps`, `/visual-qa/heading-band`, `/webhooks`, `/webhooks/ai-log`, `/webhooks/new`, `/webinars`, `/webinars/edit`, `/webinars/new` |
| `apps/web/src/v8/friend-add-publish/publish.tsx` | LINE・1 | `/friend-add-settings/publish` |
| `apps/web/src/v8/friend-add/editor.tsx` | LINE・1 | `/friend-add-settings` |
| `apps/web/src/v8/hq-broadcasts/create.tsx` | LINE・1 | `/hq/broadcasts/new` |
| `apps/web/src/v8/hq-broadcasts/source-picker.tsx` | LINE・1 | `/hq/broadcasts/new` |
| `apps/web/src/v8/hq-broadcasts/template-picker.tsx` | LINE・1 | `/hq/broadcasts/new` |
| `apps/web/src/v8/hq-deliveries/auto-reply-editor.tsx` | LINE・1 | `/hq/templates` |
| `apps/web/src/v8/hq-templates/detail.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates` |
| `apps/web/src/v8/hq-templates/message-form.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates` |
| `apps/web/src/v8/inbox-chat/mobile-talk-screen.tsx` | LINE・1 | `/m/chats` |
| `apps/web/src/v8/inbox-chat/template-picker-view.tsx` | LINE・1 | `/chats` |
| `apps/web/src/v8/inflow-links/new/create.tsx` | LINE・1 | `/inflow-links/new` |
| `apps/web/src/v8/mileage/ranks.tsx` | LINE・1 | `/mileage` |
| `apps/web/src/v8/nen-campaigns/column-new.tsx` | LINE・1 | `/nen-campaigns/columns/new` |
| `apps/web/src/v8/nen-campaigns/edit.tsx` | LINE・1 | `/nen-campaigns/edit` |
| `apps/web/src/v8/nen-campaigns/list.tsx` | LINE・1 | `/nen-campaigns` |
| `apps/web/src/v8/nen-campaigns/preview.tsx` | LINE・1 | `/nen-campaigns`, `/nen-campaigns/columns/new` |
| `apps/web/src/v8/onboarding/initial-menu-choice.tsx` | LINE・1 | `/accounts/new`, `/getting-started/rich-menu`, `/ops/dashboard`, `/restaurant-test/dashboard`, `/restaurant-test/reservations` |
| `apps/web/src/v8/onboarding/sample-menu.tsx` | LINE・1 | `/accounts/new`, `/ops/dashboard`, `/restaurant-test/dashboard`, `/restaurant-test/reservations`, `/rich-menus/sample` |
| `apps/web/src/v8/onboarding/style-experience-player/scenes.tsx` | LIFF,LINE・3 | `/accounts/new`, `/ops/dashboard`, `/restaurant-test/dashboard`, `/restaurant-test/reservations` |
| `apps/web/src/v8/reminders/detail.tsx` | LINE・1 | `/reminders/detail` |
| `apps/web/src/v8/reminders/ui.tsx` | LINE・1 | `/reminders/edit`, `/reminders/new` |
| `apps/web/src/v8/reminders/wizard-ui.tsx` | LINE・1 | `/reminders/new` |
| `apps/web/src/v8/restaurant/line-followup/flow-editor.tsx` | LINE・1 |  |
| `apps/web/src/v8/restaurant/line-followup/message-sample.tsx` | LINE・1 | `/restaurant-test/line-followup` |
| `apps/web/src/v8/restaurant/line-followup/reservation-form-editor.tsx` | LIFF・1 | `/restaurant-test/line-followup` |
| `apps/web/src/v8/rich-menu-edit/compatibility-form.tsx` | LINE・1 | `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates` |
| `apps/web/src/v8/rich-menus/new/create-preview-rail.tsx` | LINE・1 | `/hq/rich-menus`, `/rich-menus/edit`, `/rich-menus/new` |
| `apps/web/src/v8/scenario-detail/scenario-detail-body.tsx` | LINE・1 | `/scenarios/detail` |
| `apps/web/src/v8/scenario-first-step/first-step.tsx` | LINE・1 | `/scenarios/first-step` |
| `apps/web/src/v8/template-detail/detail.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/detail` |
| `apps/web/src/v8/template-edit/message.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/rich-video.tsx` | LINE・1 | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/template-edit/rich.tsx` | LINE・1 | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/edit` |
| `apps/web/src/v8/templates/carousel.tsx` | LINE・1 | `/broadcasts`, `/broadcasts/new`, `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/carousel` |
| `apps/web/src/v8/templates/question-new.tsx` | LINE・1 | `/hq/broadcasts/new`, `/hq/form-submissions`, `/hq/friend-attributes`, `/hq/rich-menus`, `/hq/templates`, `/templates/questions/new` |
| `apps/web/src/v8/visit-stamps/visit-stamps.tsx` | LINE・1 | `/visit-stamps` |
| `apps/web/src/v8/webinar-edit/basic-form.tsx` | LINE・1 | `/webinars/edit`, `/webinars/new` |
| `apps/web/src/v8/webinar-edit/notifications.tsx` | LINE・1 | `/webinars/edit` |

## レビューで追加した確認

- 自動で高さが変わる親を縮小の上限にせず、最大高さや寸法が固定された共通の窓だけを基準にする。親の高さが見本に追従しても、繰り返し縮み続けない。
- 最小倍率を設け、ページを送るたびに倍率を変えない。見本の上へ注意書きが後から出た場合は測り直す。
- 予約日時の見本は全候補と読み直しボタンへ内部スクロールで到達できる。勤務時間の設定も見本を先頭へそろえた。
- 一覧の引き出しの基準は326×約405px。作成窓で高さが足りない場合だけ、帯・文字・メニューまで同じ比率で縮小する。

12-12追加：[開閉ボタン撤去と常時表示の対象一覧](preview-always-1212.md)。
