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
