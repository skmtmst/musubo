> 文書：検証環境の固定集計口｜区分：今の説明｜最終確認：2026-12-04（日本時間）

# 検証環境の固定件数 API

検証 Worker の処理を読み取りだけに限定する方式。D1 の API 鍵は同一 Cloudflare アカウント内の DB 一つに絞れず、本番 DB に届く権限を与えるため使わない。Worker の D1 権限自体は読み書き可能なので、認証・固定 SQL・設定検査を一体で維持する。

`GET https://stg-api.musubo.jp/internal/staging-counts/<集計名>` に `Authorization: Bearer <STAGING_COUNT_TOKEN>` を付ける。既定では `STAGING_COUNT_ENABLED = "false"`（無効）とし、固定集計口を開くときだけ検証環境に `STAGING_COUNT_ENABLED = "true"` と専用の 32 文字以上（空白・制御文字を含まないランダム値）の `STAGING_COUNT_TOKEN` を設定する（GitHub の staging environment secret と Worker の secret に同一値を登録）。無効時（`STAGING_COUNT_ENABLED` 未設定または `"false"` かつ `STAGING_COUNT_TOKEN` 未設定）は Worker は通常起動し、集計口だけ 404 で閉じる。一方、有効時（`STAGING_COUNT_ENABLED = "true"`）に鍵が未設定・空文字・32 文字未満・空白入りの場合、無効時でも短い／空白入りの不正な鍵が残っている場合、または本番・別 DB に有効化フラグや鍵が置かれた場合は、Worker の起動検査（`fetch` 入口）・要求時の認証検査・実行スクリプトの起動前検査のいずれでも必ず拒否し、D1 には到達させない。Cloudflare Workers では初回要求時に環境変数が渡されるため、起動検査違反時は検証 Worker の全 HTTP 要求が fail-fast で失敗する（設定ミスを即時検知するための挙動）。誤設定で全 HTTP 要求が失敗した場合は、`STAGING_COUNT_ENABLED` を `"false"` へ戻し不正な `STAGING_COUNT_TOKEN` を削除または 32 文字以上の有効値へ差し替えて復旧する。SQL、クエリ文字列、本文は渡さない。応答は集計名、整数の件数、時刻と接続先名のみ。ID や行は返さない。複数の集計は別々に実行されるため、同じ瞬間のスナップショットではない。

承認通知は `approval_notifications`、`approval_center_visible`、`approval_affected_accounts`、`approval_read_records`、`approval_quarantined_notifications`、`approval_quarantined_center_visible`、`approval_quarantined_visible_staff`、`approval_quarantined_staff_with_reads`。隔離通知のアカウントがない行は従来どおり後半の対象外。担当者数は対象アカウントに見える担当者を全体で重複除去した人数であり、アカウント別の内訳は出さない。写真は `photo_safety_recheck`（スキャンがちょうど1件かつ clean 1件でない写真）。

## 確認と停止

配備前に `corepack pnpm --filter worker exec vitest run src/routes/readonly-count.test.ts` で staging の D1 ID と本番 D1 ID が異なること、固定 SQL・認証・ログを検査する。本番設定はこの secret を持たず、環境名も production のため 404。配備後は、司令塔が staging secret を安全に渡して上記のいずれかを呼び、`database` が `nen-line-stg` であること、設定ファイルの D1 binding が検証 ID `00bd7aca-950b-4d67-b865-fd7427b9c43f` に一致することを照合する。応答の名前は設定に基づく表示で、DB 自体の身分証明ではない。実配備のバインディングも Cloudflare 側で別途確認する。

止めるときは検証 Worker の `STAGING_COUNT_ENABLED` を `"false"`（または未設定）へ戻し、Worker の `STAGING_COUNT_TOKEN` と GitHub staging environment の同名 secret を削除する。鍵が漏れた場合は両方を新しい値に交換する。ログは共通ロガーを使い、日時・固定の集計名（code）・件数（count、失敗時はなし）・応答状態（status で成否を判別）を記録する。共通ロガーがログ種別・内部識別欄も付ける。認証情報や要求内容は記録しない。

#314 の workflow は別の枝で `photo_safety_recheck` を同じ Bearer 認証で呼び出す。ただし件数だけでは写真ごとの ID、R2 のキー、review/public URL、各スキャン状態、R2 オブジェクトの存在・ETag・サイズを使う既存の暗号化台帳や再確認作業は置き換えられない。代替手順の判断が必要。

承認通知の固定分類は `approval_scope_`（隔離・MCP・手動）および `approval_reason_`（分類理由）に続く固定名で通知件数を返す。`approval_quarantined_staff_approve_0` / `_1` は隔離対象アカウントを閲覧できる担当者のうち、`broadcast.approve` の権限キーを持たない／持つ人をそれぞれ全体で重複除去した人数。`approval_affected_accounts` は全承認通知に含まれるアカウントを全体で重複除去した数で、従来の分類ごとのアカウント数の合計とは異なる。人が複数アカウントで権限の状態を変える場合、0・1の両方に数えられる。

本番にもルートは登録されるが、環境判定により認証より前に404を返す。専用の回数制限はない。鍵の管理と必要時の停止を徹底する。

配備後は、配備結果の Worker version ID を指定し、リポジトリのルートから次を実行する（version ID は司令塔が配備記録から取得）。Cloudflare の出力で `DB` binding の `database_id` が上記検証IDであると確認し、取得できない・異なる場合は利用を中止する。出力に秘密が含まれないことを確認してから共有する。

```sh
corepack pnpm exec wrangler versions view <version-id> --config apps/worker/wrangler.staging.toml
```
