# ClamAV スキャナーサービス

用途：写真の安全確認向け外部ウイルス検査 HTTP アダプター、定義更新の入口、Dockerfile、実 ClamAV 結合試験の一式。説明、確認日：2026-12-02。

## 構成

- `src/server.ts`：`POST /scan`、`GET /healthz`、`GET /readyz` を提供する HTTP サーバー。Worker の外部検査契約に合わせて `Authorization: Bearer <鍵>`、上限サイズ・サイズ一致、ミラー同期の健全性・世代（`syncStatus`）、ディスク上の定義一式（`main`・`daily`・`bytecode` および任意 `custom-*.{ndb,hdb}`）の鮮度、さらに `clamd` の `zVERSION`（`daily` 版）と `bundleId` canary 署名（3 点＋カスタム定義＋`releaseId` に紐づく読み込み完了）を照合し、`{"verdict":"clean"}` または `{"verdict":"quarantined"}` を返す。初回同期完了前（`definitions_sync_pending`）・同期中（`definitions_syncing`）・切替中（`definitions_reloading`）・同期失敗中・版不一致・定義欠落の間は手元の旧定義が期限内でも必ず `503`（fail-closed）とし、`/readyz`・`/scan` ともに確認開始時と応答直前の同期世代を比較して確認中に同期開始・世代変化があれば `503` とする。
- `src/clamd-client.ts`：`clamd` と Unix ソケット／TCP で `zPING`・`zVERSION`・`zRELOAD`・`zINSTREAM` を話すクライアント。画像はメモリ内だけで扱い、ディスクへ保存しない。
- `src/clamd-supervisor.ts`：起動時に定義が無く `clamd` を立ち上げられなかった場合や `clamd` 停止時に、定義同期後に `clamd` を安全に自動起動・`zPING` 準備確認するスーパーバイザ。
- `src/definitions.ts`：`main`・`daily`・`bytecode` の 3 点すべての先頭 512 バイト CVD ヘッダーから発行時刻と版を読み、ファイル更新日時ではなく定義本体の鮮度と 3 点ヘッダー＋任意カスタム定義（`custom-*.{ndb,hdb}`）の SHA-256＋`manifest.json` の `releaseId` 由来の `bundleId` を算出する。
- `src/reloader.ts` / `src/prepare-defs-cli.ts`：起動時と稼働中の定期周期（既定 5 分間隔、`DEFINITION_SYNC_INTERVAL_MS`）で `MIRROR_SOURCE_DIR` の `current` から定義一式（公式 3 点と任意 `custom-*.{ndb,hdb}`）と SHA-256 を検証・同期（新版から外れた旧カスタム定義も削除）し、`release-canary.ndb` を更新して未起動の `clamd` があれば自動起動、稼働中なら `zRELOAD` を送り、新 `bundleId` の読み込み完了まで照合する。同期開始の瞬間に保留状態（`503`）へ移して単調増加する同期世代を進め、完了するまで HTTP 側へ非 2xx を伝える。
- `src/image-check.ts`：ClamAV で未検出となった画像バイト列に対し、隔離した `node:worker_threads` ワーカー（ヒープ上限＋強制中断期限 `worker.terminate()` 付き）で本体構造と資源上限を検証する。PNG（寸法上限・全チャンク CRC-32＋`IDAT` の `zlib` 展開長）・JPEG（寸法上限・`DQT`・`SOF`・`SOS`・符号化本体・`EOI`）・GIF（寸法・フレーム数・累積画素上限・Image Descriptor・LZW 圧縮本体の実復号・終端 `0x3B`）・可逆 WebP（`VP8L` および `ALPH` の `C=1` について、先に単一フレーム最大 2,500 万画素・累積最大 3,200 万画素・最大 64 フレーム・最大 256 ハフマン群・最大 131,072 ハフマン木ノード・最大復号ステップ数を確保前に確認した上で、変換画像・正準ハフマン木・LZ77 後方参照・色キャッシュを最終画素まで実復号）・非可逆 WebP（`VP8 ` および `VP8X`+`ALPH`+`VP8 ` について RIFF/チャンク境界とパディング、キャンバス/フレーム寸法整合と画素上限、10 バイトキーフレームヘッダーと開始印 `0x9d 0x01 0x2a`、RFC 6386 Partition 0 のフレームヘッダー・係数確率更新・全マクロブロック予測モードと全 DCT パーティションの全マクロブロック係数トークン列のエントロピー復号完結、`ALPH` チャンク長または可逆圧縮本体を検証）を実施する。本体欠落・破損画像は `422`（`corrupted_image`）、寸法・画素・符号表メモリ・復号時間の上限超過は `413`（`image_limits_exceeded`）、構造検証に対応しない HEIC / HEIF 等は `415`（`unsupported_image_format`）で拒否し `clean` にしない。
- `src/updater.ts` / `src/updater-cli.ts`：`freshclam` を一時ディレクトリへ出力して 3 点すべての鮮度を検証し、補助ロックの時間削除に頼らない POSIX 原子的ディレクトリロック（`.publish.lock.d` への非空ステージディレクトリ `rename`・所有者固有ファイル `owner-<ownerId>.json`・ロック内フェンスリンク `next-current-<ownerId>`・`O_RDWR` ハートビート延長・inode 照合・空ディレクトリ限定 `rmdir` 解放）と世代の巻き戻り防止の下で `releases/<releaseId>/` へ書き終えてからロック内フェンスリンクを 1 回の `rename` で `current` へ切り替える。失効回収で旧所有者のフェンスリンクを無効化するため、所有権確認直後に長時間停止して復帰しても `rename` 自体が `ENOENT` で失敗し `current` を上書きできず、他者のロックにも一切触れない。
- `src/logger.ts`：件数・判定分類・所要時間・定義経過時間だけを出す構造化 JSON ロガー。画像本文・ファイル名・鍵・URL クエリは記録しない。
- `Dockerfile`・`docker/`：`tsconfig.build.json` で実行用コードのみをビルドし、`SCANNER_MODE=scanner` と `SCANNER_MODE=updater` の両方を起動できるコンテナ定義。`clamd.conf` は `StreamMaxLength 9M`・`MaxFileSize 9M`・`MaxScanSize 25M`・`AlertExceedsMax yes` を設定し、上限超えで末尾まで検査できないファイルを `clean` にしない。
- `integration/real-clamav.test.ts`：Docker デーモンが利用可能なときだけ実行される実 ClamAV 結合試験（Docker 無し環境では自動スキップ）。

## 画像形式と壊れた画像の責任分界

- **Worker 側**：写真再確認で外部検査へ送る前に、`builtinFileScan`・`imageDimensions`・`stripImageMetadata` により形式一致・寸法・末尾付加データ・派生画像の一致を確認済みである。
- **本サービス側**：ClamAV 自体は壊れた画像にもウイルス未検出（`OK`）を返すため、`clamd` 検査で未検出となった後に `src/image-check.ts`（隔離 Worker スレッド＋強制中断期限付き）で PNG / JPEG / GIF / WebP の構造と資源上限を再確認する。
  - **可逆 WebP（`VP8L` および `ALPH` の可逆圧縮 `C=1`）**：変換画像・ハフマン符号表・LZ77・色キャッシュを最終画素まで復号する。細工した少バイト入力からのメモリ・CPU 増幅を防ぐため、確保前に寸法・単一／累積画素・フレーム数・ハフマン群数・総ノード数・処理ステップ数を制限し、超過時は `413`（`image_limits_exceeded`）、破損時は `422`（`corrupted_image`）とする。
  - **非可逆 WebP（`VP8 ` および `VP8X`+`ALPH`+`VP8 `）**：店舗・利用者が日常的に使う標準形式であるため受け入れつつ、RIFF／チャンク長と偶数パディング、`VP8X`／`ANMF` の寸法整合と画素上限、キーフレーム開始印（`0x9d 0x01 0x2a`）、RFC 6386 Partition 0（ブール算術フレームヘッダー・係数確率更新・全マクロブロックの予測モードとスキップ判定）および全 DCT パーティション（全マクロブロックの Y2／Y／U／V 係数トークン列）を最終マクロブロックまでエントロピー復号し、`ALPH` 本体の整合と併せて圧縮本体の途中切断やデータ不足を `422`（`corrupted_image`）、寸法・画素・ステップ数の上限超過を `413`（`image_limits_exceeded`）として拒否する。画素値を生成する逆 DCT・画面内予測・ループフィルタは破損判定に不要なため省略し、省メモリ（行単位の非ゼロ文脈配列のみ）・短時間でビットストリーム完結性を確認する設計としている。
  - **非対応形式（HEIC / HEIF 等）**：`415`（`unsupported_image_format`）とし、`clean` にしない。EICAR を画像 MIME で送る検査を妨げないよう、`clamd` 検査を構造確認より先に実行する。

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

- **実行日時**：2026-12-02 23:58 JST
- **実行コマンド**：`corepack pnpm exec vitest run --config services/clamav-scanner/vitest.integration.config.ts --reporter=verbose`
- **実行環境・条件**：ローカル Colima（`aarch64`、2 CPU、4 GiB RAM、Docker 29.9.2）、`node:22-slim` ＋ Debian Bookworm `clamav-daemon` / `clamav-freshclam` `1.4.6`、取得定義 `main` v63 / `daily` v28199 / `bytecode` v339（3,628,220 署名、カスタム定義追加後 3,628,221 署名）、**合成データのみ使用**（実写真なし、Google Cloud 未使用）、試験後に全テスト用コンテナ・ボリューム・イメージ削除および `colima stop` 済み。
- **異なる定義ファイル（v1 → v2）による稼働中更新試験の手順**：
  1. 公式署名付き 3 点（`main`・`daily`・`bytecode`）に **第 1 版の定義ファイル `custom-rules-v1.ndb`**（合成マーカー V1 のみ検知）を加えて `runDefinitionUpdate` ＋ `createDirectoryMirrorPublisher` で公開 → 稼働中スキャナーが自動同期・`zRELOAD` して `/readyz` が v1 の `releaseId`/`bundleId` になり、マーカー V1 が `quarantined`（`SyntheticCustomThreatV1.UNOFFICIAL FOUND`）・マーカー V2 が `clean` であることを確認。
  2. 旧 `custom-rules-v1.ndb` を除き、内容・ファイル名・SHA-256・署名が異なる **第 2 版の定義ファイル `custom-rules-v2.ndb`**（合成マーカー V2 のみ検知）を公式 3 点と併せて新版公開 → 稼働中スキャナーが自動で旧定義削除・新定義同期・`zRELOAD` を行い、`/readyz` が v2 の `releaseId`/`bundleId` へ切り替わり、**検知結果が逆転（マーカー V2 が `quarantined`・`SyntheticCustomThreatV2.UNOFFICIAL FOUND`、マーカー V1 が `clean`）** かつ旧 canary `clean`・新 canary `quarantined`・EICAR `quarantined`・正常 PNG `clean` になることを確認。

| # | 試験項目 | 入力・条件（合成データのみ） | 期待結果 | 実測結果 | 判定 |
| --- | --- | --- | --- | --- | --- |
| 1 | `healthz`・`readyz`（3 点読み込み確認） | 実 `freshclam` 取得後の実 `clamd`（`main` v63 / `daily` v28199 / `bytecode` v339 ＋ canary） | 200（3 点の版番号・`releaseId` を返却） | `200`（`mainVersion: 63`, `dailyVersion: 28199`, `bytecodeVersion: 339`、5 ms） | 合格 |
| 2 | 正常な合成画像 4 形式（複数画素 GIF 含む） | 完全な合成 PNG・JPEG・1x1 GIF・2x2 LZW GIF・WebP | 200 `{"verdict":"clean"}` | 5 種すべて `200` `clean`（計 24 ms） | 合格 |
| 3 | EICAR ウイルス検知 | EICAR 試験文字列（`image/png` と `application/octet-stream`） | 200 `{"verdict":"quarantined"}` | 両方 `200` `quarantined`（`Eicar-Test-Signature FOUND`、計 7 ms） | 合格 |
| 4 | 破損画像・LZW 破損 GIF・ヘッダーのみ・非対応形式 | 壊れた PNG・JPEG、本体なし GIF、LZW 破損 GIF、本体なし WebP・VP8X のみ、ヘッダーのみ HEIC | 破損/本体なし `422`、HEIC `415`（`clean` 不可） | 破損/本体なし 6 種すべて `422`、HEIC `415`（計 21 ms） | 合格 |
| 5 | 認証・サイズ不一致・HTTP 上限超え | 認証なし、誤トークン、申告サイズ不一致、8 MiB + 1 B | 401 / 401 / 400 / 413 | `401` / `401` / `400` / `413`（計 10 ms） | 合格 |
| 6 | ClamAV 内部上限超え（`AlertExceedsMax`） | 30 MiB の 0 バイト列を gzip 圧縮（約 30 KiB、HTTP 上限内だが展開後 `MaxFileSize 9M` 超） | 非 `clean`（`quarantined`） | `200` `quarantined`（実 `clamd`：`Heuristics.Limits.Exceeded.MaxFileSize FOUND`、79 ms） | 合格 |
| 7 | `main` のみ不一致→稼働中自動再読込 | `daily` 同版のまま `main.cvd` のみ改変→2 秒周期の定期同期で正規ミラー再読込 | 不一致中は `readyz`/`scan` とも `503`、再読込後に `200` 復帰 | 不一致中 `503`（`definitions_bundle_mismatch`）→ `zRELOAD` 後 `200` 復帰（2.26 s） | 合格 |
| 8 | 異なる定義ファイル（v1 → v2）の公開→稼働中サーバーへの反映 | 公式 3 点＋`custom-rules-v1.ndb`（V1 検知）公開後、公式 3 点＋`custom-rules-v2.ndb`（V2 検知・v1 削除）を新版公開 | `/readyz` の `releaseId`・`bundleId` が v1 → v2 へ切替、検知結果が V1 検知・V2 未検知 → V2 検知・V1 未検知へ逆転、旧 canary `clean`・新 canary `quarantined` | 実 `clamd` が 3,628,221 署名を再読込し v1（`a3fe4545e69d`, `SyntheticCustomThreatV1`）→ v2（`7f0d31bc1e8c`, `SyntheticCustomThreatV2`）へ版と検知結果の両方が完全切替（76.96 s） | 合格 |
| 9 | 稼働中ミラー整合性失敗→fail-closed→復旧 | ミラー `current/manifest.json` の SHA-256 を改ざん→復元 | 失敗中は旧定義が期限内でも `readyz`/`scan` とも `503`（`mirror_checksum_mismatch`）、復元後に `200` 復帰 | 失敗中 `503`（`mirror_checksum_mismatch`）→ 復元後 `200` 復帰（2.31 s） | 合格 |
| 10 | 起動時定義欠落→後追い定義到着→`clamd` 自動起動復旧 | 空ミラーボリュームで起動（`clamd` 未起動・`503`）→後から定義をミラー公開 | 起動直後 `readyz`/`scan` とも `503`、定義公開後に `clamd` 自動起動・`readyz` `200`・PNG `clean`・EICAR `quarantined` | 起動直後 `503` → 自動定義同期＋`clamd` 自動起動で `200` 復旧、PNG `clean`・EICAR `quarantined`（8.59 s） | 合格 |
| 11 | 定義欠落コンテナ（ミラー未設定） | 定義空・ミラー未設定コンテナへ `readyz`・`scan` | 両方 `503` | 両方 `503`（8 ms） | 合格 |
| 12 | コンテナログの非漏洩・設定健全性 | トークン・ファイル名・URL クエリ付き送信後の `docker logs` | 秘密値 0 件・`Parse error` 0 件 | すべて 0 件（15 ms） | 合格 |
