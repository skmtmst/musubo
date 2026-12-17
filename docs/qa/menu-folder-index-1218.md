# 予約メニューのフォルダ索引（814）検証

- 基準: `origin/codex/development` = `ac00b164667395d1d0f05b5268ef36d9f0411934`。
- 診断: `DOCTOR_LOCAL=1 bash scripts/codex/doctor.sh` は合格。
- ローカル SQLite 3.53.2 に `schema.sql` と813までの全704ファイルを数値順で適用。既存生成器と同じ文分割・既存列/オブジェクトの重複許容を使用。外部キーを有効にして実行計画を採取。その後814を2回適用し再採取した。実データ・リモートD1は使用していない。
- 回帰試験: `packages/db/test/814-booking-menu-folder-index.test.ts`。`pnpm --filter @line-crm/db exec vitest run test/814-booking-menu-folder-index.test.ts` で、索引追加前後の計画・再適用・削除済みを含む所属解除を確認できる。

## 調べたSQLと呼出元

1. `packages/db/src/folders.ts` の `deleteFolder`（`apps/worker/src/routes/friend-attributes-folders-handlers.ts` の削除処理から呼出）。下記は関数内の最後のDELETE文そのもの。`menus.folder_id REFERENCES folders(id) ON DELETE SET NULL` によってSQLite内部で削除済みも含む所属照合・所属解除が行われる。子照合相当のSELECTと所属解除相当のUPDATEも独立して記録した。
2. 同ファイルの `getFolderItemCounts` は `booking_menu` を `menus` / `line_account_id` / `deleted_at IS NULL` に展開。フォルダ別集計と未分類集計の2本を、実際の `sqlIdSet` と同じ `json_each(?)` 条件で記録。許可アカウントなしの分岐は `1 = 0` で結果を返さない。
3. `apps/worker/src/routes/booking/register-menus-read.ts` の一覧SQLは `m.line_account_id = ? AND m.deleted_at IS NULL`。folder_idを返すがSQLではフォルダを絞らない。`apps/web/src/v8/booking-menus/tabs/menus-tab.tsx:111` が取得後の配列を `menu.folder_id` で絞る。従ってフォルダ別一覧用の追加SQLはない。
4. `packages/db/src/menu-versions.ts` のフォルダ名の取得は、メニューを主キーで取得した後に `folders.id` を参照する。`apps/worker/src/routes/form-routing.ts` も所属を返すだけで、フォルダによるメニュー検索はない。

新索引は通常索引 `idx_menus_folder_id ON menus(folder_id)`。削除済み行も含め、既存の部分索引を維持する。表の作り直し・既存索引削除はない。下記の空DBでの測定では、件数集計が引き続き既存複合索引を選ぶことも確認した。

## EXPLAIN QUERY PLAN の実測

以下のDELETEはplan中のmenusに関する行だけを抽出。それ以外のSQLはplanの全行を記録。空のローカルDBで測定した計画であり、実環境の経過時間は測っていない。

```text
SQLite 3.53.2; migrations applied: 704; latest 813_hq_media.sql

BEFORE
FK child lookup (all rows)
SELECT rowid FROM menus WHERE folder_id = ?
[ { id: 2, parent: 0, notused: 216, detail: 'SCAN menus' } ]
FK SET NULL (all rows)
UPDATE menus SET folder_id = NULL WHERE folder_id = ?
[ { id: 4, parent: 0, notused: 216, detail: 'SCAN menus' } ]
Folder delete (actual SQL from deleteFolder)
WITH RECURSIVE children(id, account_id, kind) AS (
    SELECT id, account_id, kind FROM folders WHERE parent_id = ?
    UNION SELECT f.id, f.account_id, f.kind FROM folders f JOIN children c ON f.parent_id = c.id
  ) DELETE FROM folders WHERE id = ? AND NOT EXISTS (
    SELECT 1 FROM children c WHERE c.account_id IS NOT folders.account_id OR c.kind <> folders.kind
  ) AND (kind <> 'tag' OR NOT EXISTS (
    SELECT 1 FROM tags t WHERE (t.folder_id = folders.id OR t.folder_id IN (SELECT id FROM children))
      AND t.line_account_id IS NOT folders.account_id
  ))
[ { id: 299, parent: 0, notused: 216, detail: 'SCAN menus' } ]
Grouped folder counts
SELECT folder_id, COUNT(*) AS item_count FROM menus WHERE folder_id IS NOT NULL AND line_account_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL GROUP BY folder_id
[
  {
    id: 7,
    parent: 0,
    notused: 106,
    detail: 'SEARCH menus USING INDEX idx_menus_folder (line_account_id=? AND folder_id>?)'
  },
  { id: 11, parent: 0, notused: 0, detail: 'LIST SUBQUERY 1' },
  {
    id: 13,
    parent: 11,
    notused: 0,
    detail: 'SCAN json_each VIRTUAL TABLE INDEX 1:'
  },
  {
    id: 32,
    parent: 0,
    notused: 0,
    detail: 'USE TEMP B-TREE FOR GROUP BY'
  }
]
Unfiled count
SELECT COUNT(*) AS unfiled_count FROM menus WHERE folder_id IS NULL AND line_account_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
[
  {
    id: 4,
    parent: 0,
    notused: 107,
    detail: 'SEARCH menus USING INDEX idx_menus_folder (line_account_id=? AND folder_id=?)'
  },
  { id: 8, parent: 0, notused: 0, detail: 'LIST SUBQUERY 1' },
  {
    id: 10,
    parent: 8,
    notused: 0,
    detail: 'SCAN json_each VIRTUAL TABLE INDEX 1:'
  }
]

AFTER (814 applied twice)
FK child lookup (all rows)
SELECT rowid FROM menus WHERE folder_id = ?
[
  {
    id: 2,
    parent: 0,
    notused: 52,
    detail: 'SEARCH menus USING COVERING INDEX idx_menus_folder_id (folder_id=?)'
  }
]
FK SET NULL (all rows)
UPDATE menus SET folder_id = NULL WHERE folder_id = ?
[
  {
    id: 4,
    parent: 0,
    notused: 52,
    detail: 'SEARCH menus USING COVERING INDEX idx_menus_folder_id (folder_id=?)'
  }
]
Folder delete (actual SQL from deleteFolder)
WITH RECURSIVE children(id, account_id, kind) AS (
    SELECT id, account_id, kind FROM folders WHERE parent_id = ?
    UNION SELECT f.id, f.account_id, f.kind FROM folders f JOIN children c ON f.parent_id = c.id
  ) DELETE FROM folders WHERE id = ? AND NOT EXISTS (
    SELECT 1 FROM children c WHERE c.account_id IS NOT folders.account_id OR c.kind <> folders.kind
  ) AND (kind <> 'tag' OR NOT EXISTS (
    SELECT 1 FROM tags t WHERE (t.folder_id = folders.id OR t.folder_id IN (SELECT id FROM children))
      AND t.line_account_id IS NOT folders.account_id
  ))
[
  {
    id: 299,
    parent: 0,
    notused: 52,
    detail: 'SEARCH menus USING COVERING INDEX idx_menus_folder_id (folder_id=?)'
  }
]
Grouped folder counts
SELECT folder_id, COUNT(*) AS item_count FROM menus WHERE folder_id IS NOT NULL AND line_account_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL GROUP BY folder_id
[
  {
    id: 7,
    parent: 0,
    notused: 106,
    detail: 'SEARCH menus USING INDEX idx_menus_folder (line_account_id=? AND folder_id>?)'
  },
  { id: 11, parent: 0, notused: 0, detail: 'LIST SUBQUERY 1' },
  {
    id: 13,
    parent: 11,
    notused: 0,
    detail: 'SCAN json_each VIRTUAL TABLE INDEX 1:'
  },
  {
    id: 32,
    parent: 0,
    notused: 0,
    detail: 'USE TEMP B-TREE FOR GROUP BY'
  }
]
Unfiled count
SELECT COUNT(*) AS unfiled_count FROM menus WHERE folder_id IS NULL AND line_account_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
[
  {
    id: 4,
    parent: 0,
    notused: 69,
    detail: 'SEARCH menus USING INDEX idx_menus_folder (line_account_id=? AND folder_id=?)'
  },
  { id: 8, parent: 0, notused: 0, detail: 'LIST SUBQUERY 1' },
  {
    id: 10,
    parent: 8,
    notused: 0,
    detail: 'SCAN json_each VIRTUAL TABLE INDEX 1:'
  }
]
```

## 独立レビューの補足（Gemini Neon）

司令塔から共有されたNeonのローカルSQLite実測では、704本のmigrationを適用し、削除・ON DELETE SET NULL・再帰CTEを含む4本で新索引の利用を確認した。以下はNeonの測定結果であり、上記の空DBでの実測とは別の結果として記録する。

- `ANALYZE` を実行した `getFolderItemCounts` は、2,000行では一時的に新索引を選び、10,000行では既存の複合部分索引を選んだ。性能劣化は確認されなかったとの報告。
- 選ばれる索引はデータ件数と統計によって変わるため、常に既存索引が選ばれるとは限らない。新索引は全行の所属照合・所属解除を受け持ち、既存の部分索引はアカウントごとの削除されていないメニューの集計を受け持つ。

## 検証結果

- DB関連Vitest: 5ファイル・13件合格（807、814、bootstrap、bootstrap-drift、bootstrap-numeric-order）。全migrationからの生成・生成物との一致も確認。
- Worker関連Vitest: 3ファイル・41件合格（booking-menu-folders、folder-item-counts-account-boundary、folder-api-upgrade）。
- Worker型検査: `pnpm --filter worker typecheck` 合格。
- 品質検査: `pnpm quality:check --base ac00b164667395d1d0f05b5268ef36d9f0411934` 合格。引数なしの初回は必須base不足で未実行となったため、baseを明示して実施。
- `git diff --check` 合格。
- 807の既存試験は814が必要とするfolder_idを追加する前の状態を作るため、814を807の後へ延期。番号順適用の検証経路も残した。
- push・PR作成・リモートD1適用・配備は実施しない。PR未採番のため反映履歴は指定された0000ファイルで、PR番号は未記載。

## 採番の確認

- 作成前とコミット前にoriginを再取得。本線の最新番号は813、814は未使用。公開中PR45件にも814は未使用（コミット前は各PRの全ファイルページを取得）。
- コミット前の本線SHAも `ac00b164667395d1d0f05b5268ef36d9f0411934` で、テスト開始前から変更なし。

## レビュー指摘への対応と再検証

- QA文書と反映履歴を `docs/README.md` へ各1回登録。反映履歴のファイル名は指定どおり0000のまま。
- 一時スクリプトへの案内を削除し、リポジトリ内の回帰試験への案内に統一。空DBの計画とNeonの統計付き実測を区別した。
- `pnpm exec tsx scripts/docs/check.ts`: 合格。
- `pnpm exec vitest run scripts/docs/catalog.test.ts`: 1ファイル・23件合格。
- `pnpm test:scripts`: 119ファイル・1,014件合格。
- `git diff --check`: 合格。
