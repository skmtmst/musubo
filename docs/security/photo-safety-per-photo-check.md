> 文書：検証環境の写真ごとの安全確認（設計書）｜区分：設計案（レビュー待ち）｜最終確認：2026-12-04（日本時間）

# 検証環境の写真ごとの安全確認口（設計書）

## 1. 目的と位置づけ

安全確認の記録（`media_file_scans`）が「ちょうど 1 件かつ `clean` 1 件」になっていない古い投稿写真について、写真ごとの状態と R2 実体の版・存在を照合するための **検証環境専用の読み取り口** を設計する。

- **#338 の固定件数 API とは分離する**：#338（`/internal/staging-counts/*`）は「整数件数のみを返し、行や ID は一切返さない」境界を維持する。写真ごとの確認は目的と扱う情報が異なるため、独立した別の口・別の認証鍵で設計する。
- **従来の D1 API 読み取り鍵は使わない・復活させない**：Cloudflare の D1 API トークンは同一アカウント内の DB 1 つに権限を絞れず、本番 D1 に到達し得るため使用しない（`PHOTO_INVENTORY_D1_READ_TOKEN` 等の D1 読み取り鍵は復活させない）。
- **設計レビュー完了まで実装・workflow 実行は行わない**：本書は設計レビュー用の正本であり、検証専用の口の実装、PR #314 の workflow 書き換え、workflow の起動はすべて本設計書のレビュー通過後に別工程で実施する。

## 2. 検証専用の口の仕様（案）

### 入口と環境制限

- エンドポイント：`GET https://stg-api.musubo.jp/internal/staging-photo-safety/unverified`
- 環境境界（認証より前に判定し、1 つでも不一致なら 404 を返す）：
  - `DEPLOY_ENV === 'staging'`
  - `WORKER_NAME === 'nen-line-stg'`
  - `D1_DATABASE_ID === '00bd7aca-950b-4d67-b865-fd7427b9c43f'`（検証 D1）
  - `MEDIA_R2_BUCKET_NAME === 'nen-line-stg-images'`（検証 R2）
- 本番設定（`apps/worker/wrangler.toml`）には専用の認証鍵を設定せず、環境判定により本番では常に 404 で閉じる。
- メソッドは `GET` のみ。任意の SQL、クエリ文字列、リクエスト本文はすべて拒否（404）する。件数が上限を超える場合の分割取得が必要になっても、固定件数ページング用の検証済みカーソル以外はいかなる検索条件も受け付けない。

### 認証と鍵の要件

- 認証方式：`Authorization: Bearer <STAGING_PHOTO_CHECK_TOKEN>`
- 鍵の分離：#338 の `STAGING_COUNT_TOKEN` とは **別の専用 Secret** を使う（Worker secret と GitHub `staging` environment secret に同一値を登録）。
- 鍵の強度検査（起動時・要求時・クライアント実行前の 3 段階で必須）：
  - 32 文字以上、前後空白なし、空白・制御文字を含まないランダム文字列であること。
  - 未設定・32 文字未満・不正形式の場合は D1 にも R2 にも一切触れず必ず拒否する（要求時は 503、起動・設定検証およびクライアントスクリプトはエラー終了）。
  - 比較は SHA-256 ダイジェストの定数時間比較を行う。
- 応答ヘッダ：`Cache-Control: no-store`。クライアント側は `redirect: 'error'` で転送を禁止する。

### 取得する固定の写真情報だけ（読み取り専用）

- Worker 内の SQL はコードに固定した単一の `SELECT` のみとし、`DB.prepare(...).all()` だけを使用する（`INSERT` / `UPDATE` / `DELETE` / `exec` / `batch` は禁止）。
- 抽出対象は「`media_file_scans`（`subject_kind = 'photo'`、同一 `line_account_id`）の件数がちょうど 1 件かつ `clean = 1`・`pending = 0`・`rejected/quarantined = 0` を満たさない写真」に固定する。
- DB から読む列は再確認に必要な最小限のみとする：
  - 写真 ID（`id`）
  - スキャン状態の内訳件数（`scans`, `clean`, `pending`, `blocked`）
  - R2 照合用のメタデータとキー候補（`nen_photo_submissions` の `r2_key`, `review_r2_key`, `public_r2_key`, `image_byte_size`, `content_type`, `review_version`, `content_hash`、および旧形式 URL から安全に抽出した相対キー；`nen_photo_derivatives` の `kind`, `r2_key`, `byte_size`, `content_type`, `source_version`）
  - 元の信頼できる版情報（`photo_safety_rechecks` が存在する場合の `original_key`, `original_etag`, `original_sha256`, `review_key`, `review_etag`, `public_key`, `public_etag`）。これらは Worker 内部の照合にのみ使用し、応答 JSON・ログにはキーもハッシュも出力しない。
- **投稿者情報・友だち情報・氏名・連絡先・メッセージ本文・コメント等の顧客個人情報は SQL で取得しない。**

## 3. R2 の版と存在の照合方式（期待版の出所と判定ルール）

### 第一案（推奨）：検証 Worker 内での `IMAGES.head()` 完結型と 2 段階の版一致判定

検証 Worker にバインドされた検証専用 R2 バケット（`IMAGES` = `nen-line-stg-images`）に対し、Worker 自身が `IMAGES.head(key)` のみを実行して存在と版を照合する。`nen_photo_submissions` と `nen_photo_derivatives` は R2 の ETag 列を持たないため、キー・サイズ・MIME の一致だけでは「棚卸し以前に同じキー・同じサイズ・同じ MIME の別画像へ置換されていないこと」を証明できない。そのため、版照合は **第 1 段階（棚卸し取得時：D1 期待メタデータ＋元の信頼できる版情報との照合）** と **第 2 段階（後続処置の実行直前：元の版確認済みの期待版との再照合）** の 2 段階で厳密に定義し、元の版との一致を証明できない場合は必ず **未確認（`unverified_origin`）として自動処置を止める**。

#### 共通の前提（対照オブジェクト確認・読み取り専用・保存場所の非露出）

1. **対照オブジェクト（コントロールキー）の確認**：最初に `PHOTO_INVENTORY_R2_CONTROL_KEY`（検証バケットに置いた既知の確認用オブジェクト）へ `IMAGES.head()` を行い、取得できなければ R2 参照系の異常とみなして処理を中断（503・fail-closed）する。これにより「接続障害をオブジェクト不在と誤認する事故」を防ぐ。
2. **読み取り専用**：対象写真ごとに `original` / `review` / `public` の 3 種別について `IMAGES.head(key)` だけを実行する（画像本体の `get` や書き込み `put`/`delete` は一切使わない）。
3. **保存場所（R2 キー・URL）を応答へ出さない**：R2 の照合を Worker 内で完結させることで、応答 JSON に `r2_key`・`review_r2_key`・`public_r2_key`・`review_image_url`・`public_image_url` の生パスを含めずに済む。返すのは `id`・スキャン件数内訳・種別ごとの照合結果（`status`・`safeToProceed`・`originVerified`）と版スナップショット（`versions`）のみとする。
4. **R2 S3 読み取り鍵の不要化**：GitHub Actions 側に R2 の S3 資格情報（`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` 等）を登録する必要がなくなり、権限の露出面を最小化できる。

#### 第 1 段階（棚卸し取得時）：D1 期待メタデータ＋元の信頼できる版情報 vs 現時点 R2 実体

- **期待メタデータの出所（D1 正本）**：
  - `original`：`nen_photo_submissions` の `r2_key`（期待キー）、`image_byte_size`（期待サイズ）、`content_type`（期待 MIME）。※`media_file_scans.size_bytes` は未スキャン・不整合写真の確認対象そのものであるため期待値の代用には使わない。
  - `review` / `public`：`nen_photo_derivatives`（`photo_id = p.id AND kind IN ('review','public') AND source_version = p.review_version`）の `r2_key`（最新 `review_version` に紐づく期待キー）、`byte_size`（期待サイズ）、`content_type`（期待 MIME）、`source_version`（`p.review_version` との一致）。あわせて `nen_photo_submissions.review_r2_key` / `public_r2_key`（未設定時は旧形式 URL から安全抽出した相対キー）とのキー一致も照合する。
- **元の信頼できる版情報の出所（棚卸し以前の置換が無いことを証明するための必須根拠）**：
  - **出所 A（記録済み期待 ETag：`photo_safety_rechecks`）**：対象写真に `photo_safety_rechecks` 行があり、かつ現在の `nen_photo_submissions` とキーおよび原本ハッシュが整合している場合（`r.original_key = p.r2_key`・対象種別のキー一致・`p.content_hash IS NOT NULL AND r.original_sha256 = p.content_hash`）、種別ごとの記録済み ETag（`original_etag` / `review_etag` / `public_etag`）を元の信頼できる期待 ETag として R2 `head().etag` と照合する。
  - **出所 B（原本の内容ハッシュ照合：`nen_photo_submissions.content_hash` vs R2 `head().checksums.sha256`）**：`original` に限り、`photo_safety_rechecks` が未作成でも `nen_photo_submissions.content_hash`（投稿時に記録した 64 桁 SHA-256）が存在し、かつ R2 `head()` がオブジェクトの `checksums.sha256` を返せる場合は両者を照合する。（現行の投稿処理は R2 `put` 時に `sha256` を明示指定していないため既存オブジェクトでは通常未取得となる。また `review` / `public` 派生にはハッシュ列が無いため、出所 A が無ければ `head()` 単体では元の版を証明できない。）
  - **出所 A・B のどちらも照合できない場合**：キー・サイズ・MIME が一致していても **棚卸し以前の同一サイズ・同一 MIME 置換を否定できない** ため、`match` とは判定せず **`unverified_origin`（未確認・自動処置禁止）** とする。自動合格・自動公開へは進まず、本体 `get` によるハッシュ検証・外部スキャンを伴う既存の再確認フロー（`POST /api/nen-members/photos/:id/safety/recheck`）または再アップロード／手動確認へ回す。
- **判定ルール（すべて安全側・fail-closed）**：

| 状態コード | 条件 | `originVerified` / `safeToProceed` |
| --- | --- | --- |
| `match` | R2 実体が存在し有効な `etag`・`size`・`contentType` が取得でき、D1 期待メタデータ（キー・サイズ・MIME、派生は `source_version === review_version` も）が一致し、かつ **元の信頼できる版情報（出所 A の記録済み期待 ETag、または `original` の出所 B の `content_hash === R2 checksums.sha256`）とも完全一致** | `true` / `true`（元の版との一致を証明済み。取得した `{ etag, size, originVerified: true, sha256? }` を第 2 段階の期待版として暗号化成果物へ記録） |
| `not_applicable` | 任意派生（`review` / `public`）のキー・URL・派生行・再確認記録キーがすべて未設定 | `true` / `true`（派生未生成のため照合対象外） |
| `unverified_origin` | R2 実体が存在し D1 期待メタデータ（キー・サイズ・MIME、派生は `source_version` も）は一致するが、元の信頼できる版情報（出所 A の整合済み期待 ETag、または `original` の出所 B の SHA-256 照合）が利用できず、棚卸し以前の置換が無いことを証明できない | `false` / `false`（**未確認として自動合格・自動処置を停止**。本体 `get`＋ハッシュ検証を伴う既存再確認フローまたは手動確認へ回す） |
| `expected_missing` | D1 期待メタデータが欠落（旧行の `image_byte_size IS NULL`・`content_type` 欠落・該当 `review_version` の派生行なし） | `false` / `false`（一致を証明できないため自動合格・自動処置不可、要手動確認） |
| `unresolved_key` | キー未設定かつ旧形式 URL から安全に相対キーを抽出できない | `false` / `false`（照合不能、自動合格不可、要手動確認） |
| `object_missing` | 期待キーに対して R2 実体が不在（404） | `false` / `false`（実体欠落、不整合として要処置） |
| `mismatch` | 派生キー・再確認キーと投稿行キーの不一致、`recheck` の `original_sha256 !== content_hash`、`source_version !== review_version`、R2 `size !== 期待 byte_size`、R2 `contentType !== 期待 content_type`、または **元の信頼できる版情報（記録済み期待 ETag / R2 `checksums.sha256`）との不一致** | `false` / `false`（棚卸し以前の置換・改変・派生ずれを検知、自動処置禁止・要再スキャン／隔離確認） |
| `metadata_missing` | R2 `head` は返ったが `etag`・`size`・`contentType` のいずれかが欠落・不正 | `false` / `false`（取得異常として fail-closed、処理中断 503） |

#### 第 2 段階（後続処置の実行直前）：元の版確認済み期待版 vs 処置直前 R2 実体

- **期待版の出所**：第 1 段階で **`match`（`originVerified === true`）** と証明された対象写真・種別について暗号化成果物（`photo-inventory.enc`）へ記録した `{ etag, size, originVerified: true, sha256? }` スナップショット（ETag の前後二重引用符は正規化済み）。
- **判定ルール（すべて安全側・fail-closed）**：後続の再スキャン確定・公開停止・隔離等の自動処置を実行する直前に再度 `IMAGES.head(key)` で現時点の `{ etag, size, sha256? }` を取得し、期待版と比較する。第 1 段階で `originVerified !== true`（`unverified_origin` 等）だった写真は、棚卸し時の ETag を後から再比較しても置換前の元の版とは照合できないため、**ETag・size が棚卸し時点と一致していても必ず自動処置を止める**。

| 状態コード | 条件 | 安全側の結果（`safeToProceed`） |
| --- | --- | --- |
| `version_matched` | 期待版が `originVerified === true` であり、期待版・現時点実体ともに非空 `etag` と非負安全整数 `size` を持ち、`actual.etag === expected.etag && actual.size === expected.size`（期待版に `sha256` がある場合は `actual.sha256 === expected.sha256` も） | `true`（元の版確認済みかつ棚卸し後も差し替わっていないため処置続行を許可） |
| `origin_unverified` | 期待版の `originVerified !== true`（棚卸し時点で元の信頼できる版情報と照合できていない） | `false`（**元の版未確認のため自動処置を中止**・実体ハッシュ検証を伴う再確認または手動確認が必須） |
| `expected_version_missing` | 期待版が `originVerified === true` だが `etag` または `size`（あるいは指定された `sha256`）が欠落・不正 | `false`（処置中止・再棚卸し必須） |
| `actual_object_missing` | 処置直前の R2 に実体が存在しない（404） | `false`（処置中止・自動合格／公開禁止） |
| `actual_metadata_missing` | 処置直前の R2 `head` に有効な `etag`・`size`（期待版に `sha256` がある場合は有効な `actual.sha256`）が無い | `false`（処置中止・fail-closed） |
| `version_mismatch` | `actual.etag !== expected.etag`、`actual.size !== expected.size`、または期待 `sha256` と `actual.sha256` が不一致 | `false`（棚卸し後に R2 実体が差し替わったため処置中止・再棚卸しおよび再スキャン必須） |

判定ロジックの仕様検証モジュールと単体試験は `scripts/photo-safety/version-match.mjs`・`scripts/photo-safety/version-match.test.mjs` に配置し、元の信頼できる版情報との不一致・欠落（`unverified_origin` / `origin_unverified`）・棚卸し後の差し替えがいずれも安全側（`safeToProceed: false`）へ倒れることを機械検証する。

## 4. ログと平文成果物に残さないルール

- **Worker ログ**：共通ロガーに固定コード（例：`staging_photo_check.unverified`）、実行日時、HTTP ステータス、対象件数（整数）のみを記録する。写真 ID・R2 キー・URL・ETag・Bearer 鍵・DB/R2 の生エラー文言は一切出力しない。
- **GitHub Actions ログ・Step Summary**：標準出力および Step Summary に出すのは件数（例：`{ "count": N }`）と成否のみとする。写真 ID・保存場所（R2 キー／URL）・ETag・復号内容・秘密値は一切出力しない。
- **平文成果物の禁止**：クライアントスクリプトは応答をメモリ上で直接暗号化し、平文 JSON をファイルへ保存しない・Artifact にアップロードしない。暗号化後のバイナリのみ `0600` 権限で一時領域へ書き出してアップロードする。

## 5. 取得の権限・保存期間・暗号化した成果物の扱い

### 取得・実行権限

- **workflow 起動条件**：`workflow_dispatch` の手動起動のみ許可し、`github.repository == 'skmtmst/musubo'` かつ `github.ref == 'refs/heads/codex/development'` に限定する。`permissions: { contents: read }` の最小権限で実行し、`persist-credentials: false` とする。
- **実行・閲覧できる人**：GitHub の `staging` environment（オーナーおよび共同開発者の承認・管理対象）に紐づけ、Artifact のダウンロード権限もリポジトリの権限者に限定する。

### 暗号化した成果物の扱い

- **暗号方式**：AES-256-GCM（32 バイト専用鍵 `PHOTO_INVENTORY_ENCRYPTION_KEY`、実行ごとにランダム生成する 12 バイト IV、16 バイト認証タグ）で暗号化した単一ファイル（`photo-inventory.enc`）をアップロードする。
- **鍵の管理**：`PHOTO_INVENTORY_ENCRYPTION_KEY` は GitHub `staging` environment secret と復号権限者の安全な秘密保管庫だけで管理し、リポジトリ・Issue・PR・Slack・ログには一切書かない。
- **復号手順**：復号スクリプト（`scripts/photo-safety/decrypt-inventory.mjs`）は権限者の手元端末でのみ実行し、鍵は標準入力から渡してシェル履歴に残さない。復号した内容（写真 ID 等）を Issue・PR・Slack・平文ファイルへ転記しない。

### 保存期間と破棄

- **GitHub Actions Artifact**：`retention-days: 7` を上限として自動削除する。再確認作業が完了した時点で手動削除することを原則とする。
- **手元端末の一時復号データ**：再確認作業の終了後、当日中（作業完了直後）に手元端末から削除する。
- **専用口と鍵の閉鎖**：対象写真の再確認と処置が完了したら、Worker Secret と GitHub staging Secret から `STAGING_PHOTO_CHECK_TOKEN`（および不要になった `PHOTO_INVENTORY_ENCRYPTION_KEY` / `PHOTO_INVENTORY_R2_CONTROL_KEY`）を削除して口を閉じる。

## 6. 実装時に必須とする自動検査と配備後確認

本設計書のレビュー承認後、実装 PR では以下を自動試験で必ず検証する（守りを外すと試験が落ちることを確認する）：

1. 鍵の未設定・32 文字未満・空白入りが起動時・要求時・クライアント実行前で拒否され、D1・R2 に一切到達しないこと。
2. `DEPLOY_ENV !== 'staging'`・検証以外の D1 ID・検証以外の R2 バケット名で 404 となり、D1・R2 に到達しないこと。
3. 固定 `SELECT` と `IMAGES.head()` だけを使い、D1 書き込み・R2 `get`/`put`/`delete` を一切呼ばないこと。
4. コントロールオブジェクト不在時に fail-closed（503）で止まること。
5. 版一致判定（第 1 段階の D1 期待メタデータ＋元の信頼できる版情報との照合・第 2 段階の元の版確認済み期待版との再照合）で、元の版未確認（`unverified_origin` / `origin_unverified`）・期待値欠落・R2 実体不在・メタデータ欠落・サイズ/MIME/ETag/SHA-256/キー不一致がいずれも安全側（`safeToProceed: false`）へ倒れること（`scripts/photo-safety/version-match.test.mjs` で先行検証済み）。
6. Worker ログ・クライアント標準出力/エラー・Step Summary に写真 ID・R2 キー・URL・認証鍵が一切出ないこと。
7. `wrangler.staging.toml` の `DB` と `IMAGES` の実バインディングが検証専用であり、本番 `wrangler.toml` と異なること。

配備後の実バインディング確認手順（workflow 起動前に毎回実施）：

```sh
corepack pnpm exec wrangler versions view <version-id> --config apps/worker/wrangler.staging.toml
```

出力された実配備バインディングで `DB` の `database_id` が `00bd7aca-950b-4d67-b865-fd7427b9c43f`、`IMAGES` の `bucket_name` が `nen-line-stg-images` であることを確認し、取得できない・異なる場合は workflow を起動せず中止する。

## 7. 実施順序（ゲート）

1. **本 PR（設計書および版一致判定の仕様試験）**：本設計書と版一致判定の純粋モジュール・試験（`scripts/photo-safety/version-match.mjs`・`version-match.test.mjs`）をレビューに提出する。Worker 専用口・migration・workflow 変更および実行は行わない。
2. **別 PR（専用口の実装）**：本設計書の承認後に検証専用口・クライアント・自動試験を実装する。
3. **検証配備と実バインディング確認**：検証 Worker へ配備し、`wrangler versions view` で D1・R2 バインディングを実測確認する。
4. **PR #314 workflow の更新と実行**：D1 API 鍵を完全に外し、検証専用口を呼ぶ形へ差し替えたうえで、承認のもと 1 回だけ起動する。
