# ClamAV スキャナーサービス

用途：写真の安全確認向け外部ウイルス検査 HTTP アダプター、定義更新の入口、Dockerfile の一式。説明、確認日：2026-12-02。

## 構成

- `src/server.ts`：`POST /scan`、`GET /healthz`、`GET /readyz` を提供する HTTP サーバー。Worker の外部検査契約に合わせて `Authorization: Bearer <鍵>`、上限サイズ・サイズ一致、定義の鮮度（発行時刻 24 時間以内）を検証し、`{"verdict":"clean"}` または `{"verdict":"quarantined"}` を返す。
- `src/clamd-client.ts`：`clamd` と Unix ソケット／TCP で `zPING` / `zINSTREAM` を話すクライアント。画像はメモリ内だけで扱い、ディスクへ保存しない。
- `src/definitions.ts`：`.cvd` / `.cld` の先頭 512 バイトヘッダーから実際の発行時刻を読み、ファイル更新日時ではなく定義本体の鮮度を判定する。
- `src/updater.ts` / `src/updater-cli.ts`：`freshclam` を実行して定義の鮮度を検証し、原子的リネームでミラー先へ公開する更新役の入口。
- `src/logger.ts`：件数・判定分類・所要時間・定義経過時間だけを出す構造化 JSON ロガー。画像本文・ファイル名・鍵・URL クエリは記録しない。
- `Dockerfile`・`docker/`：`SCANNER_MODE=scanner`（検査本体）と `SCANNER_MODE=updater`（定義更新 Job）の両方を起動できるコンテナ定義。

## 主な環境変数

| 変数名 | 既定値 | 説明 |
| --- | --- | --- |
| `PORT` | `8080` | 待ち受けポート |
| `SCANNER_MODE` | `scanner` | `scanner` または `updater` |
| `SCANNER_BEARER_TOKEN` | 必須（32 文字以上） | Bearer 認証の共有鍵（Secret Manager 等から注入。コード・ログに書かない） |
| `CLAMD_SOCKET_PATH` | `/var/run/clamav/clamd.sock` | `clamd` の Unix ソケット経路（未設定時は `CLAMD_HOST` / `CLAMD_PORT` を使用） |
| `CLAMAV_DB_DIR` | `/var/lib/clamav` | 定義ファイル（`.cvd` / `.cld`）の格納先 |
| `MAX_SCAN_BYTES` | `8388608`（8 MiB） | 受信サイズの上限 |
| `SCAN_TIMEOUT_MS` | `25000` | `clamd` 応答待ちの上限ミリ秒 |
| `MAX_DEFINITION_AGE_SECONDS` | `86400`（24 時間） | 定義発行時刻の許容経過秒数 |
| `MIRROR_TARGET_DIR` | `/var/lib/clamav` | 更新役が検証済み定義を公開する先 |

## 手元での単体試験（clamd 不要・合成データのみ）

リポジトリ直下で次を実行します。試験では合成画像と EICAR 試験用文字列だけを使い、実際の写真や顧客データは使いません。

```bash
corepack pnpm exec tsc -p services/clamav-scanner/tsconfig.json --noEmit
corepack pnpm exec vitest run --config services/clamav-scanner/vitest.config.ts
```

## Docker を使った実 ClamAV 結合試験の手順（任意）

手元に Docker がある環境では、コンテナ内で実際の `freshclam` と `clamd` を動かして合成データのみで結合試験できます（Google Cloud・Cloudflare には接続しません）。

```bash
# 1. コンテナをビルド
docker build -t clamav-scanner-local services/clamav-scanner

# 2. 一時ボリュームを用意し、定義更新 Job モードで定義を取得
mkdir -p /tmp/clamav-local-db
docker run --rm \
  -e SCANNER_MODE=updater \
  -e MIRROR_TARGET_DIR=/mirror \
  -v /tmp/clamav-local-db:/mirror \
  clamav-scanner-local

# 3. 検証用の一時トークンを生成してスキャナーを起動（使い捨て）
TEST_TOKEN="$(openssl rand -hex 24)"
docker run --rm -d --name clamav-scanner-test \
  -p 18080:8080 \
  -e SCANNER_MODE=scanner \
  -e SCANNER_BEARER_TOKEN="$TEST_TOKEN" \
  -v /tmp/clamav-local-db:/var/lib/clamav:ro \
  clamav-scanner-local

# 4. 準備完了を確認
curl -sS http://127.0.0.1:18080/readyz

# 5. 合成 PNG（1x1）を送信して {"verdict":"clean"} を確認
node -e 'process.stdout.write(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==","base64"))' > /tmp/synth.png
SIZE="$(wc -c < /tmp/synth.png | tr -d " ")"
curl -sS -X POST http://127.0.0.1:18080/scan \
  -H "Authorization: Bearer $TEST_TOKEN" \
  -H "Content-Type: image/png" \
  -H "x-file-scan-mime: image/png" \
  -H "x-file-scan-filename: synth.png" \
  -H "x-file-scan-size: $SIZE" \
  --data-binary @/tmp/synth.png

# 6. 後片付け
docker stop clamav-scanner-test
rm -rf /tmp/clamav-local-db /tmp/synth.png
```
