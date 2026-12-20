> 文書：統括メディアの見本URLの保存防止｜区分：作業報告｜最終確認：2026-12-21（日本時間）

# 見本URLの保存入口の確認

基準点：`a2bb89be1f8d6080ecbbe5288737ec45fe94c200`（origin/codex/development）。
作業枝：`codex/kenta-richmenu-preview-url-1221`。Worker の修正のみ。画面・DB・配備は変更しない。

## 原因と対応

共通の境界検査は認証済みの API 本文を対象にしていたが、JSON 以外の Content-Type は除外していた。リッチメニューなどの保存ルートは、同じ本文を Content-Type にかかわらず JSON として読めるため、形式を変えると見本URLを保存できた。

また、複製・予約・公開・外部取込・テンプレート参照は、本文に見本URLを含めずに保存済みデータや外部データから取り込めた。これらは共通の URL 判定を保存・外部操作の前に追加した。応答は共通の `422 / HQ_MEDIA_PREVIEW_NOT_DELIVERABLE` と同じ日本語の理由に統一した。

## 対象一覧

| 入口 | 対応 |
| --- | --- |
| `POST /api/rich-menus` | `areas[].action.uri` を共通境界で検査。Content-Type 偽装でも除外しない |
| `POST /api/rich-menu-groups`、`PATCH /api/rich-menu-groups/:id` | ボタン・画像を含む本文全体を共通境界で検査。Content-Type 偽装でも除外しない |
| `POST /api/rich-menu-groups/:id/duplicate` | 複製元のページ・ボタン・画像参照を読み、複製前に検査 |
| `POST /api/rich-menu-groups/:id/schedule` | 保存済み定義を予約スナップショットへ書く前に検査 |
| `POST /api/rich-menu-groups/:id/publish` | 保存済み定義を公開記録へ書く前・LINE操作前に検査。再試行も同じ公開関数を通る |
| 予約の定期実行・期間終了後の再公開による復元 | 共通の公開前検査でも見本URLを拒否し、既存予約の写しをLINEへ出さない |
| `POST /api/rich-menu-groups/:id/test-apply` | 保存済み定義を本人へテスト適用する前に検査 |
| `POST /api/rich-menu-groups/import` | LINEから取得したボタン定義を、画像取得・保存の前に検査 |
| `POST /api/templates`、`PUT /api/templates/:id` | カード（Flex・カルーセル）・ボタン・画像を本文の共通境界で検査。Content-Type 偽装でも除外しない |
| `POST /api/templates/:id/publish` | 公開する本文・複数通・カードの動作・質問を保存済みの下書きから検査 |
| `POST /api/templates/:id/revert` | 過去の版を新たな公開版へ戻す前に、参照元の版を検査 |
| `POST /api/message-templates`、`PUT /api/message-templates/:id` | 短文テンプレートのボタンを共通境界で検査。Content-Type 偽装でも除外しない |
| `POST /api/auto-replies`、`PUT /api/auto-replies/:id` | 本文は共通境界で検査。作成・更新時にテンプレートから補完した本文も検査 |
| `POST /api/auto-replies/drafts`、`PUT /api/auto-replies/:id/draft` | 本文は共通境界、テンプレートを参照して補完した設定は保存前にも検査 |
| `POST /api/auto-replies/:id/publish` | 保存済み設定と参照先テンプレートの公開本文・複数通を検査 |

追加で形式偽装を防いだ保存経路（本文の共通境界）：

| 機能 | 保存入口 |
| --- | --- |
| 一斉配信 | `POST /api/broadcasts`、`PUT /api/broadcasts/:id` |
| シナリオの段 | `POST /api/scenarios/:id/steps`、`PUT /api/scenarios/:id/steps/:stepId` |
| リマインダー | `POST /api/reminders`、`PUT /api/reminders/:id`、下書き保存 |
| オートメーション | `POST /api/automations`、`PUT /api/automations/:id`、`PUT /api/automation-drafts/:id`、`POST /api/automation-templates/:key/drafts` |
| 友だち追加ルール | `POST /api/friend-add-rules/drafts`、`PUT /api/friend-add-rules/:id/draft` |
| LINE通知 | `POST /api/line-notifications/customer-definitions` |
| EC通知 | `PUT /api/ec-commerce/settings/:eventType` |

これら14の代表的な method/path は境界試験で、見本URLを後続処理に渡さず422、公開URLを後続処理へ渡すことを確認した。既存の保存試験も併せて確認する。一斉配信の取消は定義を保存しないため、フォームの専用読取・不正UTF-8の拒否を維持する。

カードメッセージに独立した保存APIはなく、テンプレートの Flex・カルーセルとして保存する。
一斉配信・シナリオ・リマインダー・友だち追加ルール・オートメーション・LINE通知・EC通知も、JSON本文の共通境界の対象。ボタン定義の保存は形式を偽装したJSONでも除外しない。問い合わせ・不具合報告・署名付き通知の例外は維持する。
統括の配信・テンプレートの保存は、既存の公開URLへの変換処理を維持する。

リッチメニュー画像のバイナリアップロード2経路は、既存の形式・容量検査を維持する。画像の参照文字列を定義や保存済みデータへ入れる場合は、ボタンと同じURL判定で拒否する。

## 試験の証拠

- 修正前：保存済み見本URLの複製・予約は `201`。見本URLをJSON以外の3種類のContent-Typeで作成すると `200`。テンプレート・自動応答の保存済みボタンの公開と、テンプレートの過去版への復元、自動応答のテンプレート参照更新も `200`。
- 予約の定期実行：修正前は見本URLの写しでも成功。修正後は `failed` になり、LINE作成・切替は0回。正しい公開URLは `completed`。
- 修正後：同じ入力を `422 / HQ_MEDIA_PREVIEW_NOT_DELIVERABLE` で拒否し、複製・予約・公開記録やLINE呼出しを残さない。
- 正しい公開URL：作成・更新・複製・予約・取込・テンプレート／自動応答の保存と公開、LINE直接作成とリッチメニュー公開が成功。
- 通常のJSON、入れ子のJSON、URI、画像参照、Content-Type偽装、本文を送らない保存済みデータ経由を試験。
- 既存の複製試験は、ページまで読む実装に合わせてDBモックを更新。期待する認可・確認キー・冪等性の条件は維持。

リッチメニューの公開には別途画像・実機確認などの条件がある。見本URLの試験はその条件より前の拒否も確かめ、正しいURLの公開は既存の実LINE相当の公開試験で完了まで確かめる。

## 終了前の検査

- 関連18ファイル・601試験：合格。
- Workerの型検査・ビルド：終了コード0。ビルドの既存の大きな分割ファイルの警告はあり。
- `pnpm -s quality:check --base origin/codex/development`：終了コード0。件数は基準から増減なし。
- `node scripts/verify-no-source-visual-contracts.mjs --base origin/codex/development`：終了コード0、新規0。
- `npx -y tsx scripts/docs/check.ts`、`git diff --check`：合格。
- 独立レビューで指摘された既存予約の定期実行も対策済み。予約の写しからの再現試験を追加した。
