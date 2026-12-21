# 共通の選択帯の確認（12-12 指摘）

## 対応範囲

- 共通帯の文言を、検索・絞り込みなしは「N件すべてを選択する」、ありは「条件に合うN件すべてを選択する」に切り替える。並び順の変更は絞り込みに数えない。
- 選択解除は共通部品が持ち、操作の右端の「選択を外す」1つにする。Escによる解除も保つ。
- 初期表示の承認待ち・審査待ちなど、操作できる対象の制限だけでは「条件に合う」を付けない。検索・追加の絞り込みがあるかで決める。
- 分類：見た目の変更（文言と解除ボタンの配置）。Penは操作していない。司令塔による絵の承認・照合前は列車に入れない。

## 帯を使う画面（21画面）

直接13画面、共通のフォルダ移動経由9画面。アフィリエイターは両方を使うため重複を除くと21画面。

| 画面 | URL | 帯の入口 | 全件選択の絞り込み判定 |
|---|---|---|---|
| テンプレート：メッセージ・質問・リッチビデオ | `/templates` | `v8/templates/list-table.tsx` | 検索・フォルダ・絞り込み |
| 自動応答 | `/auto-replies` | `v8/auto-replies/list-table.tsx` | 検索・フォルダ・絞り込み |
| 共通情報 | `/contents/vars` | `v8/common-vars/list-table.tsx` | 検索・フォルダ・絞り込み |
| シナリオ | `/scenarios` | `v8/scenarios/list.tsx` | 検索・フォルダ・状態・今月作成 |
| リマインダ | `/reminders` | `v8/reminders/list.tsx` | 検索・フォルダ・状態・友だち指定 |
| 友だち | `/friends` | `v8/friends/list/list.tsx` | 検索・タグ・詳細条件・担当・注目・スコア等 |
| 流入経路 | `/inflow-links` | `v8/inflow-links/list.tsx` | 検索・フォルダ・絞り込み |
| メディア | `/contents` | `v8/contents/list.tsx` | 検索・フォルダ・種類・未使用等 |
| 紹介の成果承認 | `/affiliates?tab=approvals` | `v8/affiliates/approvals.tsx` | 検索・注意候補・紹介者指定（選べる対象は承認待ちのみ） |
| アフィリエイター | `/affiliates` | `v8/affiliates/affiliators.tsx` とフォルダ移動 | 検索・フォルダ・稼働状態・報酬等 |
| 写真審査 | `/nen-members` | `v8/nen-posts/review-list.tsx` | 検索（選べる対象は審査待ちのみ） |
| 飲食店：デリバリー注文 | `/restaurant-test/delivery` | `v8/restaurant/delivery/orders.tsx` | 全件選択リンクなし |
| 飲食店：品切れ管理 | `/restaurant-test/delivery?view=sold-out` | `v8/restaurant/delivery/bulk.tsx` | 全件選択リンクなし |
| 成果の定義 | `/affiliates?tab=points` | `v8/conversions/list.tsx` → フォルダ移動 | 全件選択リンクなし |
| 一斉配信 | `/broadcasts` | `v8/broadcasts/folder-selection.tsx` → フォルダ移動 | 全件選択リンクなし |
| 紹介の案件 | `/affiliates?tab=offers` | `v8/affiliates/offers.tsx` → フォルダ移動 | 全件選択リンクなし |
| イベント | `/events` | `v8/events/list.tsx` → フォルダ移動 | 全件選択リンクなし |
| 外部送信 | `/webhooks` | `v8/webhooks/outgoing.tsx` → フォルダ移動 | 全件選択リンクなし |
| マイレージ特典 | `/mileage?tab=rewards` | `v8/mileage/rewards.tsx` → フォルダ移動 | 全件選択リンクなし |
| 自動化ルール | `/automations` | `v8/automations/list.tsx` → フォルダ移動 | 全件選択リンクなし |
| 共通アクション | `/common-actions` | `v8/automations/common-actions.tsx` → フォルダ移動 | 全件選択リンクなし |

共通のフォルダ移動は `components/shared/use-folder-move.tsx`。テンプレートの素材タブにはまだ帯がないため、この21画面には含めない。案件とマイレージ特典はフォルダ移動部品を呼ぶが、現在は複数選択の入口がなく、帯は0件で非表示。この2画面は通常の一覧の写真とコードで確認する。

## 1件目の保留理由（テンプレート全タブ統一）

質問・リッチビデオは既にメッセージと同じ `list-table.tsx` を使う。別の `asset-list.tsx` を使うのはカルーセル・リッチメッセージ・リサーチ（独立したクーポン一覧も同部品）。

素材の一覧応答には使用数がなく、使用先確認APIもない。素材の削除は `apps/worker/src/routes/broadcast-message-assets.ts` から `packages/db/src/broadcast-message-assets.ts` の直接DELETEを呼び、使用中の削除を拒否していない。画面だけでまとめ削除を追加しても「使っている所がある物は削除できない」を保証できない。

COMMON.mdの「Workerを触る必要が出た件は束から外して報告」に従い、この件は未実装。Worker・DB・migrationは変更していない。次は素材の使用先確認と削除拒否をAPI側の別件として実装し、フォルダだけを安全に移すAPIも確認したうえで、全タブの一覧・選択・帯を統一する。

## 検証と写真

- 土台：`origin/codex/development` の `9aa087aed26b707ae4ac8a47a5d3175069b4720d`。originは `https://github.com/skmtmst/musubo.git`。
- 修正前：共通帯の新しい動作試験が失敗（9件合格・1件失敗）。修正後：関連23ファイル・364件合格。空白検索、検索あり／なしのリマインダ全件選択、権限切替、使用中テンプレート、フォルダ移動、送信中の解除抑止も対象。
- Webビルド・Web型検査・変更ファイルのlint（エラー0。既存警告あり）・文書検査・差分検査が合格。
- pattern監査：土台との差分で新しい候補0、一時許可0、未許可0。Penは読んでいない。
- Gemini Neonの独立レビュー後、ボタンの高さ・空白検索・初期表示の判定を修正。再レビューで高・中の指摘なし。
- 写真は `~/lh-work/design/v8/review/req-1209/next-1212/bulk-select-unify-1211/`。比較画像は `~/lh-work/design/v8/review/req-1209/next-1212/pen-proposals/E18.png`。1440/1152の検索なし・ありを並べたもの。
- メッセージ・質問・リッチビデオは選択状態を撮影。質問とリッチビデオは専用の偽APIの応答に読み取り用見本を足した（製品コード・共有の偽APIは変更していない）。素材3タブは未実装なので、□を選んだ写真はなく、現状の写真だけを残す。
- 写真の個別結果は同フォルダの `screens.json` と `screens-followup.json`。案件とマイレージ特典は現在選択の入口がなく帯を表示できないため、通常の一覧を記録。
- 全件試験・push・PR・DB更新・配備は実施していない。


写真の最終集計は54状態（27状態×2幅）。このうち帯の表示は42状態。ページの横はみ出し・表示エラー・帯からの操作ボタンのはみ出し・解除の重複は0件で、比較画像と代表画面を目視した。メディアは帯が見える位置へスクロールして撮影した。

飲食店の2画面は偽APIの業種だけを飲食店にした。品切れ一覧の見本はすべて操作不可のサービスを含むため、帯の表示は未確認（通常表示と送信中の解除抑止試験を確認）。案件・マイレージ特典も帯の表示は未確認。これらを含む全利用画面がPen照合で合格したという報告ではない。
