用途：個人項目の台帳を更新する手順の正本。確認日：2026-12-26。

# 表・列を増減したときの台帳合わせ

表・列・保持区分が台帳と食い違うと試験が落ちます。
更新は手元のbootstrapだけをメモリ内で読み、環境のDBには接続しません。
以下はリポジトリのルートで実行します。

```sh
pnpm --dir packages/db generate:bootstrap
pnpm --dir packages/db generate:retention-fk
pnpm --dir packages/db sync:personal-data
git diff -- packages/db
```

今ある判断は引き継ぎ、消えた列は台帳から落とします。
新しい対象列は`REVIEW_REQUIRED`です。保持区分が未登録の表も確認待ちにします。
行ごと消え、共有・保持で残らない`purge`の表は、全TEXT一覧の更新だけで済みます。

住所・宛名・電話・メール・顧客ID・接続キーは`clear`が基本です。
実際の書込み、NULL・一意・JSON制約、他社との共有を見て空値と所属を決めます。
注文番号・金額・日付・内部の関連は、必要な記録かどうかを人が判断します。
`personal-data-columns.json`の判断と、確認済み個人列・所属不明表・担当者参照の
独立したfixtureは、差分の意味を確認した場合だけ手で更新します。
**赤を消すためだけにfixtureを作り直してはいけません。**

判断とレビューが済んでから、制約・保持TEXTのfixtureと試験を更新します。

```sh
pnpm exec tsx packages/db/scripts/generate-personal-data-fixtures.ts
pnpm --dir packages/db exec vitest run test/sync-personal-data-columns.test.ts src/personal-data-columns.test.ts src/data-retention-tables.test.ts --maxWorkers=1
pnpm --dir packages/db check:bootstrap
pnpm --dir packages/db check:retention-fk
git diff --check
```

新しい機能には「退会先の個人項目は消え、他社・共有分は残る」動作試験も足します。

## 代理店と共通カードの分類（2026-12-28 確認）

代理店はmusubo自身の取引先で、退会会社の顧客ではありません。
`agencies`・`agency_reward_terms`・`agency_payouts` と、名前の付いた代理店報酬の4つの表
（`agency_reward_patterns`・`agency_reward_pattern_terms`・`agency_reward_choices`・`agency_active_counts`）は運営共有の記録として
会社退会では行も連絡先も消しません。代理店自身の契約終了時の扱いは別途確認が必要です。
`tenant_agency_assignments`・`agency_reward_entries`・`musubo_headquarters_charges`・
`musubo_past_options_subscriptions` は会社に属する保持行です。金額・内部参照・日付は維持し、報酬明細の会社名と
付け替えの自由記入・操作担当者は消去します。請求控え以外に10年保持の例外は追加しません。
`registration_applications.agency_id` は取引先への内部参照として維持します。

`visit_stamp_group_stores` と `visit_stamp_transfers` は店舗のLINEアカウントで
対象を絞って削除します。他社の参加店・移行記録は残します。
カード本体は既存の保持方針を引き継ぎ、`group_policy_json` は会社退会時に空にします。
共通カードの店が順に退会する試験で、現役店の行と代理店の金額が残ることを確認します。

### 会社の担当者を兼ねる代理店のログイン（2026-12-28 オーナー決定）

有効な代理店に紐づき、招待受諾・担当者の有効化・二段階認証まで済んだ人は、
既存の運営・他社担当者と同じ保護条件で行とログイン用の子を維持します。
代理店だけを理由に残る人は、名前・メール・パスワード・二段階認証を残し、
APIキー・LINE連携・通知・会社の権限と割当を消し、代理店専用にします。
通知購読・在席・会社の権限確認記録はログインの子に含めません。
他社にも現役の役割がある人は従来の他社保護を維持し、退会会社側の所属だけを消します。
停止・招待未完了・紐付け解除の代理店は保護しません。選択後の変更も書込み時に判定し、
個人項目消去後に保護を外れた行があれば完了印を保留して次回の削除へ回します。
会社の削除完了後に代理店を外れた場合も、既存の残置処理が認証用の子から順に削除します。
削除済み会社は認証上の既存の保管状態へ寄せ、代理店・運営の正規入口を除き会社のAPIを拒否します。

## 契約前の方のお問い合わせの分類（2026-12-29 確認）

`ops_inquiries`・`ops_inquiry_messages`・`ops_inquiry_drafts`・`ops_inquiry_blocked_senders` は、
契約前の方と運営のやり取りです。どの会社にも属さないので、会社退会では消しません。
消すのは日数だけです。`apps/worker/src/features/daily-retention/inquiries.ts` が、最後のやり取りから2年、
迷惑の疑いは分けてから30日で、返信・下書き・添付ごと行を消します（許可は `DAILY_INQUIRY_RETENTION_APPROVED`）。
