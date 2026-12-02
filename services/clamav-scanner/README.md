# ClamAV スキャナーサービス

用途：写真の安全確認向け外部ウイルス検査 HTTP アダプター、定義更新の入口、Dockerfile、実 ClamAV 結合試験の一式。説明、確認日：2026-12-02。

## 構成

- `src/server.ts`：`POST /scan`、`GET /healthz`、`GET /readyz` を提供する HTTP サーバー。Worker の外部検査契約に合わせて `Authorization: Bearer <鍵>`、上限サイズ・サイズ一致、ミラー同期の健全性（`syncStatus`）、ディスク上の定義一式（`main`・`daily`・`bytecode`）の鮮度、さらに `clamd` の `zVERSION`（`daily` 版）と `bundleId` canary 署名（`main`・`daily`・`bytecode` 3 点と `releaseId` に紐づく読み込み完了）を照合し、`{"verdict":"clean"}` または `{"verdict":"quarantined"}` を返す。同期失敗中・版不一致・定義欠落の間は手元の旧定義が期限内でも必ず `503`（fail-closed）とする。
- `src/clamd-client.ts`：`clamd` と Unix ソケット／TCP で `zPING`・`zVERSION`・`zRELOAD`・`zINSTREAM` を話すクライアント。画像はメモリ内だけで扱い、ディスクへ保存しない。
- `src/clamd-supervisor.ts`：起動時に定義が無く `clamd` を立ち上げられなかった場合や `clamd` 停止時に、定義同期後に `clamd` を安全に自動起動・`zPING` 準備確認するスーパーバイザ。
- `src/definitions.ts`：`main`・`daily`・`bytecode` の 3 点すべての先頭 512 バイト CVD ヘッダーから発行時刻と版を読み、ファイル更新日時ではなく定義本体の鮮度と 3 点ヘッダー＋`manifest.json` の `releaseId` 由来の `bundleId` を算出する。
- `src/reloader.ts` / `src/prepare-defs-cli.ts`：起動時と稼働中の定期周期（既定 5 分間隔、`DEFINITION_SYNC_INTERVAL_MS`）で `MIRROR_SOURCE_DIR` の `current` から定義一式と SHA-256 を検証・同期し、`release-canary.ndb` を更新して未起動の `clamd` があれば自動起動、稼働中なら `zRELOAD` を送り、新 `bundleId` の読み込み完了まで照合する。ミラー取得や整合性確認に失敗した状態は HTTP 側へ伝達し、復旧するまで非 2xx（`503`）を維持する。
- `src/image-check.ts`：ClamAV で未検出となった画像バイト列に対し、PNG（全チャンク CRC-32＋`IDAT` の `zlib` 展開長）・JPEG（`DQT`・`SOF`・`SOS`・符号化本体・`EOI`）・GIF（Image Descriptor・LZW 圧縮本体の実復号による未定義コード/画素数不一致/途中欠損/末尾ゴミ検査・終端 `0x3B`）・WebP（`VP8 `・`VP8L`・`VP8X`+`ANMF` の実フレーム）を末尾まで検証する。本体が無いヘッダーだけのデータや破損画像は `422`（`corrupted_image`）、完全検証が難しい HEIC / HEIF 等は `415`（`unsupported_image_format`）で拒否し `clean` にしない。
- `src/updater.ts` / `src/updater-cli.ts`：`freshclam` を一時ディレクトリへ出力して 3 点すべての鮮度を検証し、所有者識別子（`ownerId`）・有効期限（`leaseUntilMs`）・ハートビート延長・所有確認フェンス・自己所有ロック限定解放を備えた排他ロックと世代の巻き戻り防止の下で `releases/<releaseId>/` へ書き終えてから `current` シンボリックリンクを 1 回の `rename` で切り替える。失効時は公開を中止し、他者のロックを削除しない。
- `src/logger.ts`：件数・判定分類・所要時間・定義経過時間だけを出す構造化 JSON ロガー。画像本文・ファイル名・鍵・URL クエリは記録しない。
- `Dockerfile`・`docker/`：`tsconfig.build.json` で実行用コードのみをビルドし、`SCANNER_MODE=scanner` と `SCANNER_MODE=updater` の両方を起動できるコンテナ定義。`clamd.conf` は `StreamMaxLength 9M`・`MaxFileSize 9M`・`MaxScanSize 25M`・`AlertExceedsMax yes` を設定し、上限超えで末尾まで検査できないファイルを `clean` にしない。
- `integration/real-clamav.test.ts`：Docker デーモンが利用可能なときだけ実行される実 ClamAV 結合試験（Docker 無し環境では自動スキップ）。

## 画像形式と壊れた画像の責任分界

- **Worker 側**：写真再確認で外部検査へ送る前に、`builtinFileScan`・`imageDimensions`・`stripImageMetadata` により形式一致・寸法・末尾付加データ・派生画像の一致を確認済みである。
- **本サービス側**：ClamAV 自体は壊れた画像にもウイルス未検出（`OK`）を返すため、`clamd` 検査で未検出となった後に `src/image-check.ts` で PNG / JPEG / GIF / WebP の本体を末尾まで再確認する。本体が無い・壊れている画像は `422`、完全検証できない HEIC / HEIF 等は `415` とし、どちらも `clean` にしない。EICAR を画像 MIME で送る検査を妨げないよう、`clamd` 検査を構造確認より先に実行する。

## 主な環境変数

| 変数名 | 既定値 | 説明 |
| --- | --- | --- |
| `PORT` | `8080` | 待ち受けポート |
| `SCANNER_MODE` | `scanner` | `scanner` または `updater` |
| `SCANNER_BEARER_TOKEN` | 必須（32 文字以上） | Bearer 認証の共有鍵（Secret Manager 等から注入。コード・ログに書かない） |
| `CLAMD_SOCKET_PATH` | `/var/run/clamav/clamd.sock` | `clamd` の Unix ソケット経路（未設定時は `CLAMD_HOST` / `CLAMD_PORT` を使用） |
| `CLAMD_AUTO_START` | `1`（コンテナ既定） | 起動時に定義欠落で `clamd` 未起動だった場合、定義同期後に Node 側から `clamd` を自動起動・準備確認する |
| `CLAMD_CONFIG_PATH` | `/etc/clamav/clamd.conf` | `CLAMD_AUTO_START` 有効時に起動する `clamd` の設定ファイル経路 |
| `CLAMAV_DB_DIR` | `/var/lib/clamav` | 定義ファイル（`main`・`daily`・`bytecode`・`release-canary.ndb`）の格納先 |
| `MIRROR_SOURCE_DIR` | 未設定 | 起動時および稼働中に定義を同期するミラー元（`current/` を優先参照） |
| `DEFINITION_SYNC_INTERVAL_MS` | `300000`（5 分） | 稼働中にミラーの更新を確かめて再読込する周期（ミリ秒） |
| `MAX_SCAN_BYTES` | `8388608`（8 MiB） | 受信サイズの上限 |
| `SCAN_TIMEOUT_MS` | `25000` | `clamd` 応答待ちの上限ミリ秒 |
| `MAX_DEFINITION_AGE_SECONDS` | `86400`（24 時間） | 定義発行時刻の許容経過秒数 |
| `MIRROR_TARGET_DIR` | `/var/lib/clamav` | 更新役が `releases/` と `current` を公開する先 |

## 試験の実行方法（合成データのみ）

### 1. 単体試験（Docker・clamd 不要）

```bash
corepack pnpm exec tsc -p services/clamav-scanner/tsconfig.json --noEmit
corepack pnpm exec tsc -p services/clamav-scanner/tsconfig.build.json --noEmit
corepack pnpm exec vitest run --config services/clamav-scanner/vitest.config.ts
```

### 2. 実 ClamAV 結合試験（Docker が動いている環境のみ実行）

手元の Docker（例：macOS なら `colima start --memory 4`、終了後 `colima stop`）を起動した状態で次を実行します。試験内でコンテナのビルド・実 `freshclam` 更新・実 `clamd` 検証・終了後のコンテナ／ボリューム／イメージ削除まで自動で行います（Google Cloud・Cloudflare には接続しません）。Docker が停止中の環境では安全にスキップされます。

```bash
corepack pnpm exec vitest run --config services/clamav-scanner/vitest.integration.config.ts
```

## 実 ClamAV 結合試験の実行記録

- **実行日時**：2026-12-02 23:09 JST
- **実行コマンド**：`corepack pnpm exec vitest run --config services/clamav-scanner/vitest.integration.config.ts --reporter=verbose`
- **実行環境・条件**：ローカル Colima（`aarch64`、2 CPU、4 GiB RAM、Docker 29.9.2）、`node:22-slim` ＋ Debian Bookworm `clamav-daemon` / `clamav-freshclam` `1.4.6`、取得定義 `main` v63 / `daily` v28199 / `bytecode` v339（3,628,220 署名）、**合成データのみ使用**（実写真なし、Google Cloud 未使用）、試験後に全テスト用コンテナ・ボリューム・イメージ削除および `colima stop` 済み。
- **新しい版への更新試験の手順**：稼働中スキャナーの `/readyz` から現行 `releaseId`・`bundleId` を取得し旧版 canary 検知（`quarantined`）を確認 → 公式署名付き 3 点を `runDefinitionUpdate` ＋ `createDirectoryMirrorPublisher` で新しい版ディレクトリ `releases/<newReleaseId>/` へ公開し `current` リンクを原子的に切替 → 稼働中スキャナーが 2 秒周期の定期同期で新版を取得・`release-canary.ndb` 更新・実 `clamd` へ `zRELOAD` → `/readyz` が新 `releaseId`・新 `bundleId` へ切り替わり、旧版 canary は `clean`（アンロード済み）・新版 canary は `quarantined`（ロード済み）・正常 PNG は `clean`・EICAR は `quarantined` になることを確認。

| # | 試験項目 | 入力・条件（合成データのみ） | 期待結果 | 実測結果 | 判定 |
| --- | --- | --- | --- | --- | --- |
| 1 | `healthz`・`readyz`（3 点読み込み確認） | 実 `freshclam` 取得後の実 `clamd`（`main` v63 / `daily` v28199 / `bytecode` v339 ＋ canary） | 200（3 点の版番号・`releaseId` を返却） | `200`（`mainVersion: 63`, `dailyVersion: 28199`, `bytecodeVersion: 339`、5 ms） | 合格 |
| 2 | 正常な合成画像 4 形式（複数画素 GIF 含む） | 完全な合成 PNG・JPEG・1x1 GIF・2x2 LZW GIF・WebP | 200 `{"verdict":"clean"}` | 5 種すべて `200` `clean`（計 19 ms） | 合格 |
| 3 | EICAR ウイルス検知 | EICAR 試験文字列（`image/png` と `application/octet-stream`） | 200 `{"verdict":"quarantined"}` | 両方 `200` `quarantined`（`Eicar-Test-Signature FOUND`、計 5 ms） | 合格 |
| 4 | 破損画像・LZW 破損 GIF・ヘッダーのみ・非対応形式 | 壊れた PNG・JPEG、本体なし GIF、LZW 破損 GIF、本体なし WebP・VP8X のみ、ヘッダーのみ HEIC | 破損/本体なし `422`、HEIC `415`（`clean` 不可） | 破損/本体なし 6 種すべて `422`、HEIC `415`（計 22 ms） | 合格 |
| 5 | 認証・サイズ不一致・HTTP 上限超え | 認証なし、誤トークン、申告サイズ不一致、8 MiB + 1 B | 401 / 401 / 400 / 413 | `401` / `401` / `400` / `413`（計 9 ms） | 合格 |
| 6 | ClamAV 内部上限超え（`AlertExceedsMax`） | 30 MiB の 0 バイト列を gzip 圧縮（約 30 KiB、HTTP 上限内だが展開後 `MaxFileSize 9M` 超） | 非 `clean`（`quarantined`） | `200` `quarantined`（実 `clamd`：`Heuristics.Limits.Exceeded.MaxFileSize FOUND`、79 ms） | 合格 |
| 7 | `main` のみ不一致→稼働中自動再読込 | `daily` 同版のまま `main.cvd` のみ改変→2 秒周期の定期同期で正規ミラー再読込 | 不一致中は `readyz`/`scan` とも `503`、再読込後に `200` 復帰 | 不一致中 `503`（`definitions_bundle_mismatch`）→ `zRELOAD` 後 `200` 復帰（2.30 s） | 合格 |
| 8 | 新しい版の公開→稼働中サーバーへの反映 | `updater` で新しい `releaseId` をミラー公開し `current` 切替→稼働中サーバーが自動同期・`zRELOAD` | `/readyz` が新 `releaseId`・新 `bundleId` に切替、旧 canary `clean`・新 canary `quarantined`、PNG `clean`・EICAR `quarantined` | 実 `clamd` が 3,628,220 署名を再読込し新 `releaseId`・新 canary（`1093cd6c5a94`）へ切替完了、旧 canary（`2648d1eda2b6`）は `clean` 化（68.52 s） | 合格 |
| 9 | 稼働中ミラー整合性失敗→fail-closed→復旧 | ミラー `current/manifest.json` の SHA-256 を改ざん→復元 | 失敗中は旧定義が期限内でも `readyz`/`scan` とも `503`（`mirror_checksum_mismatch`）、復元後に `200` 復帰 | 失敗中 `503`（`mirror_checksum_mismatch`）→ 復元後 `200` 復帰（3.51 s） | 合格 |
| 10 | 起動時定義欠落→後追い定義到着→`clamd` 自動起動復旧 | 空ミラーボリュームで起動（`clamd` 未起動・`503`）→後から定義をミラー公開 | 起動直後 `readyz`/`scan` とも `503`、定義公開後に `clamd` 自動起動・`readyz` `200`・PNG `clean`・EICAR `quarantined` | 起動直後 `503` → 自動定義同期＋`clamd` 自動起動で `200` 復旧、PNG `clean`・EICAR `quarantined`（5.78 s） | 合格 |
| 11 | 定義欠落コンテナ（ミラー未設定） | 定義空・ミラー未設定コンテナへ `readyz`・`scan` | 両方 `503` | 両方 `503`（10 ms） | 合格 |
| 12 | コンテナログの非漏洩・設定健全性 | トークン・ファイル名・URL クエリ付き送信後の `docker logs` | 秘密値 0 件・`Parse error` 0 件 | すべて 0 件（17 ms） | 合格 |
