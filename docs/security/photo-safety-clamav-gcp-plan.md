# 写真の安全確認：ClamAV 検証環境の Google Cloud 構成・試算・運用計画

用途：PR #314 の写真再確認向け外部 ClamAV 検査（[ClamAV スキャナー設計](photo-safety-clamav-scanner.md)）を検証環境へ置く前の構成・費用試算・権限・停止削除手順の計画書。説明（未実装・未配備・未承認）、確認日：2026-12-02。対象は検証環境のみ（合成画像と EICAR 試験データのみ使用）。

> **重要（費用と上限についての前提）**
> - 本書に示す金額はすべて **試算** であり、**費用の「上限」としては扱いません**。
> - 最大インスタンス数 1 台・認証・予算通知を組み合わせても、**請求を確実に止める仕組みにはなりません**（Google Cloud の予算アラートは通知のみで、課金を自動停止しません）。
> - **予算超過時にプロジェクトから支払いを自動で外す案（請求アカウントの自動解除）は採りません**。検証プロジェクト内の他資源や設定まで意図せず停止・消失するおそれがあるためです。
> - **請求アカウントの管理権限を開発作業用にもらう前提にはしません**。お金・請求に関わる操作は請求アカウント保持者のみが行います。

---

## 1. 構成

[ClamAV スキャナー設計](photo-safety-clamav-scanner.md) の契約に合わせて、検証専用の Google Cloud プロジェクトに次の 6 要素を置きます（いずれも未作成）。

| 要素 | 使うサービス | 役割と設定方針 |
| --- | --- | --- |
| **スキャン本体** | Cloud Run（サービス） | HTTP アダプター＋ClamAV（`clamd`）を載せたコンテナ。`POST /scan` で画像バイト列を受け取り、メモリ内だけで検査して `{"verdict":"clean"}` または `{"verdict":"quarantined"}` を返す。最小インスタンス `0`、最大インスタンス `1`、同時実行数 `1`、タイムアウト `30s`。 |
| **ウイルス定義の更新** | Cloud Run Job ＋ Cloud Scheduler | 6 時間ごと（1 日 4 回）に `freshclam` を実行し、取得・検証した定義ファイル（CVD）を定義保存先へ原子的に書き込む。`--max-retries=0`、`--task-timeout=5m` とし、異常時の無限リトライを防ぐ。 |
| **定義の保存先** | Cloud Storage（非公開バケット） | ClamAV のウイルス定義ミラー専用。**画像保存用のバケットは作らない**。スキャン本体は起動時・要求時にミラーの版と定義の実際の発行日時を確認し、24 時間超の古い定義はエラーとして止める。 |
| **コンテナ置き場・鍵保管** | Artifact Registry ＋ Secret Manager | Artifact Registry にスキャン／更新コンテナを置く（クリーンアップポリシーで最新 2 世代のみ保持）。Secret Manager にアプリ側 Bearer 認証のランダム鍵を保管する。 |
| **通信（出口・受け口認証）** | Cloud Run 受け口認証 ＋ インターネット送受信 | **単体検証段階（Worker 未接続）**：受け口は IAM 認証必須（`--no-allow-unauthenticated`）とし、検証担当者の呼び出しロール（`roles/run.invoker`）＋アプリ側 Bearer 鍵で検証する（IAM で拒否された外部アクセスはコンテナ未起動・課金 $0）。<br>**将来の検証 Worker 接続段階（今回対象外）**：現行 Worker は IAM ID トークンを発行せずアプリ側 Bearer 鍵で呼ぶため、公開受け口＋レート制限等の保護を別工程で設計・確認する（または Worker 側での ID トークン対応を別判断とする）。<br>**出口通信**：検査結果の小さな JSON 応答と、`freshclam` の定義取得リクエストのみ。 |
| **ログ** | Cloud Logging | `_Default` ログバケットの既定保存期間 **30 日** を使う（延長保持はしない）。件数・結果分類・所要時間・定義経過時間のみ記録し、**画像・ファイル名・個人情報・鍵・リクエスト本文・URL クエリは記録しない**。 |

---

## 2. 試算の条件と月額の目安

> **再掲**：以下は 2026-12-02 時点の Google Cloud 公式料金ページに基づく **試算** です。**費用の上限ではありません**。また、最大 1 台・認証・予算通知を組み合わせても **請求を確実に止める仕組みは無い** 前提で扱います。予算超過時の支払い自動解除は採りません。
>
> 無料枠の多く（Cloud Run / Cloud Storage / Artifact Registry / Secret Manager / Cloud Scheduler）はプロジェクトごとではなく **請求先アカウント全体で月間合算** されます（Cloud Logging の 50 GiB 無料枠のみプロジェクト単位）。同じ請求先アカウントに他プロジェクトがある場合は無料枠を分け合うため、「無料枠を使える場合」と「無料枠が 0 だった場合」の両方を出しています。未実測値や仮定には **（推測）** と記します。

### 試算に置く前提（[ClamAV スキャナー設計](photo-safety-clamav-scanner.md) の仮定ベース）
- **1 日の件数**：約 33 枚 / 日 × 2 回（再確認＋承認時再検査）＝ 約 67 回 / 日 → **月 1,000 枚 × 2 回 ＝ 2,000 リクエスト / 月**
- **1 件の大きさ**：平均 **2 MiB**（最大 8 MiB）→ 受信データ合計 **約 4 GiB / 月**（最大 16 GiB / 月）
- **スキャン本体の処理時間・スペック**：1 回あたり低温起動込み **10 秒（推測・要実測）**、**1 vCPU・2 GiB メモリ**、最小台数 **0**、最大 **1 台**、同時実行数 **1**、リクエストベース課金
- **定義更新の回数と所要時間**：6 時間ごと（1 日 4 回 ＝ 最大 **124 回 / 月**）、1 回あたり 1 vCPU・2 GiB、所要 **60〜120 秒（推測・要実測）**
- **保存量**：Cloud Storage 定義ミラー **0.3〜0.6 GB（最大 1 GB 見積・推測）**、Artifact Registry 定義抜きイメージ 1〜2 世代 **0.2〜0.5 GiB（整理忘れ時 2〜5 GiB・推測）**、Secret Manager 有効バージョン **1 件**
- **出ていく通信量（Egress）**：結果 JSON 等 **約 10 MiB 未満 / 月（推測）**（受信する画像 4〜16 GiB と定義ダウンロードは Ingress のため無料）
- **ログ量**：1 リクエスト約 2 KiB × 2,000 回 ＝ 約 4 MiB ＋ Job 分で **月数十 MiB 以下（推測）**、保存期間 **30 日**

### サービス別の単価出典と月額試算（東京 `asia-northeast1`、確認日：2026-12-02）

| 項目 | 公式料金ページ（確認日：2026-12-02） | 月間の想定使用量 | 無料枠（月間） | 超過単価（公式） | 無料枠あり試算 | 無料枠 0 試算 |
| --- | --- | --- | --- | --- | --- | --- |
| **Cloud Run 本体**（スキャン） | [Cloud Run pricing](https://cloud.google.com/run/pricing) | 2,000 回<br>20,000 vCPU 秒<br>40,000 GiB 秒 | 200 万回<br>180,000 vCPU 秒<br>360,000 GiB 秒<br>（Tier 1 換算） | $0.40 / 100 万回<br>$0.000024 / vCPU 秒<br>$0.0000025 / GiB 秒 | $0.00 | 約 $0.58 |
| **Cloud Run Job**（定義更新） | [Cloud Run pricing](https://cloud.google.com/run/pricing) | 124 回<br>7,440〜14,880 vCPU 秒<br>14,880〜29,760 GiB 秒（推測） | 240,000 vCPU 秒<br>450,000 GiB 秒<br>（Jobs / インスタンス枠） | $0.000018 / vCPU 秒<br>$0.000002 / GiB 秒 | $0.00 | 約 $0.16〜$0.33 |
| **Cloud Scheduler**（定期起動） | [Cloud Scheduler pricing](https://cloud.google.com/scheduler/pricing) | 1 ジョブ | 3 ジョブ / 請求先アカウント（※一時停止中も含む） | $0.10 / ジョブ / 月 | $0.00 | $0.10 |
| **Cloud Storage**（定義ミラー） | [Cloud Storage pricing](https://cloud.google.com/storage/pricing)<br>[Google Cloud Free Program](https://cloud.google.com/free/docs/free-cloud-features) | 保存 0.3〜0.6 GB（最大 1 GB）<br>Class A：約 620 回<br>Class B：約 2,000〜5,000 回（推測） | **東京は常時無料枠の対象外**（米国一部リージョンのみ） | Standard：$0.023 / GB-月<br>Class A：$0.005 / 1,000 回<br>Class B：$0.0004 / 1,000 回 | 約 $0.02〜$0.03 | 約 $0.02〜$0.03 |
| **Artifact Registry**（コンテナ） | [Artifact Registry pricing](https://cloud.google.com/artifact-registry/pricing) | 整理時：0.2〜0.5 GiB<br>放置時：2〜5 GiB（推測） | 0.5 GiB-月 / アカウント | $0.10 / GiB-月<br>（同一リージョン pull 無料） | 整理時：$0.00<br>放置時：約 $0.15〜$0.45 | 整理時：約 $0.05<br>放置時：約 $0.20〜$0.50 |
| **Secret Manager**（認証鍵） | [Secret Manager pricing](https://cloud.google.com/secret-manager/pricing) | 有効 1 バージョン<br>アクセス数百〜2,000 回（推測） | 有効 6 バージョン<br>アクセス 10,000 回 / アカウント | $0.06 / バージョン / 月<br>$0.03 / 10,000 回 | $0.00 | 約 $0.06〜$0.07 |
| **Cloud Logging**（30 日保存） | [Cloud Observability pricing](https://cloud.google.com/stackdriver/pricing) | 数十 MiB 以下（推測） | 50 GiB / プロジェクト（30 日保持込み） | $0.50 / GiB<br>（30 日超保持 $0.01 / GiB-月） | $0.00 | $0.00（プロジェクト枠） |
| **外へ出る通信**（Egress） | [VPC network pricing](https://cloud.google.com/vpc/network-pricing) | 受信（画像・定義）：無料<br>送信：約 10 MiB 未満（推測） | 対象宛先で月 1 GiB 無料（Premium Tier） | $0.12 / GiB（アジア・北米向け等）<br>$0.19 / GiB（豪・韓等） | $0.00 | $0.01 未満 |
| **（ビルド時）Cloud Build** | [Cloud Build pricing](https://cloud.google.com/build/pricing) | 検証中に数十分（推測） | 2,500 分 / 月（`e2-standard-2` 既定プール） | $0.006 / 分 | $0.00 | $0.00〜数セント |

### 月額試算の合計レンジ（東京 `asia-northeast1`）

| ケース | 月額試算の目安 | 補足 |
| --- | --- | --- |
| **A. 単体検証で数日動かして削除** | **約 $0.00 〜 $0.10 未満** | 合成画像・EICAR で数十回試験して速やかに削除した場合の試算 |
| **B. 1 か月稼働・無料枠に余裕あり** | **約 $0.02 〜 $0.20 / 月** | 主に東京の Cloud Storage 実費（約 $0.03）のみ |
| **C. 1 か月稼働・無料枠 0 扱い** | **約 $1.00 〜 $1.60 / 月** | 他プロジェクトで無料枠を消費済み＋イメージ増を含む試算 |
| **D. 重めスペックになった場合（推測）** | **約 $2.80 〜 $3.50 / 月** | 実測で ClamAV のメモリ不足を避けるため 2 vCPU・4 GiB・1 回 20 秒が必要になり、かつ無料枠 0 の場合の試算 |

> **参考（異常時の目安・上限ではない）**：`--max-instances=1`（1 vCPU・2 GiB）で 1 か月間 24 時間途切れず処理し続けた場合、Cloud Run の計算費だけで約 $70〜$75 / 月になります（2 vCPU・4 GiB なら約 2 倍）。さらに公開 URL で大量リクエストやログ出力が起きれば別項目も増えるため、**金額試算や設定値だけで「絶対にこれ以上かからない」とは見なせません**。単体検証中は IAM 認証必須にし、試験が終わったら速やかに停止・削除する運用でリスクを抑えます。

---

## 3. リージョン：`asia-northeast1`（東京）

- **候補リージョン**：**`asia-northeast1`（東京）**
- **選定理由**：
  1. Cloud Run の料金区分は東京も米国（`us-central1`）と同じ **Tier 1** で、単価・無料枠ともに同条件です（[Cloud Run pricing](https://cloud.google.com/run/pricing)）。
  2. 米国一部リージョンと差が出るのは Cloud Storage の常時無料枠のみですが、定義ミラー規模（0.3〜0.6 GB・推測）では **月 $0.02〜$0.03 程度** の差にとどまります。
  3. 日本から操作する Cloudflare Worker からの往復遅延を抑え（推測：東京 5〜20 ms に対し米国 130〜180 ms）、設計書の 30 秒タイムアウト制約に対して本番検討にもそのまま使える実測値を得られます。
- **同一リージョン統一の原則**：
  - **Cloud Run 本体・Cloud Run Job・Cloud Scheduler・Cloud Storage・Artifact Registry のすべてを `asia-northeast1` に揃えます**。
  - 同一リージョン内の Google Cloud サービス間通信は無料（$0）です（[Cloud Storage pricing](https://cloud.google.com/storage/pricing)）。別リージョンにまたがると、コンテナ起動のたびに定義（約 300 MB）をリージョン間転送して `$0.12 / GiB` 程度の追加通信費が発生するため、必ず同じリージョンに統一します。

---

## 4. 権限の最小範囲（請求権限は開発側へ渡さない）

役割ごとに専用のサービスアカウントを分け、必要最小限の IAM ロールだけを付けます（[Basic and predefined IAM roles](https://cloud.google.com/iam/docs/understanding-roles)）。**請求アカウントの管理権限（`roles/billing.admin` / `roles/billing.user`）およびプロジェクトの `roles/owner` は開発作業用にもらいません。**

| 主体 | 役割 | 付与する最小権限（ロールと範囲） | 持たせない権限 |
| --- | --- | --- | --- |
| **スキャン実行用サービスアカウント**<br>（例：`clamav-scanner-sa`） | Cloud Run サービス実行 | - `roles/storage.objectViewer`（定義ミラーバケットのみ）<br>- `roles/secretmanager.secretAccessor`（Bearer 認証鍵シークレットのみ）<br>- `roles/logging.logWriter` | ストレージ書き込み・他シークレット閲覧・IAM・請求 |
| **定義更新 Job 用サービスアカウント**<br>（例：`clamav-updater-sa`） | Cloud Run Job 実行 | - `roles/storage.objectAdmin`（定義ミラーバケットのみ）<br>- `roles/logging.logWriter` | スキャン用鍵の閲覧・Cloud Run サービス変更・請求 |
| **Scheduler 起動用サービスアカウント**<br>（例：`clamav-scheduler-sa`） | 6 時間ごとの Job 起動 | - `roles/run.invoker`（定義更新 Job に対してのみ） | ストレージ・シークレット・他リソース操作・請求 |
| **呼び出し側（単体検証段階）** | 手動／試験からの呼び出し | - 単体検証担当アカウントに `roles/run.invoker`（スキャンサービスのみ）＋アプリ側 Bearer 鍵（検証時に使用） | `allUsers`（未認証公開は単体検証では付けない） |
| **呼び出し側（将来の Worker 接続・今回対象外）** | 検証 Worker からの呼び出し | 現行 Worker は IAM ID トークンを発行せず、Worker 側の環境シークレット（例：`FILE_SCAN_SECRET_CLAMAV`）に入れた鍵を `Authorization: Bearer <鍵>` で送る仕様。接続段階では「公開受け口＋Bearer 鍵＋レート制限」か「Worker 側の IAM ID トークン対応＋`roles/run.invoker`」かを別工程で判断する。 | 鍵のログ出力・リポジトリ記録 |
| **デプロイ担当者（開発側）** | 検証専用プロジェクト内の配備・試験 | 検証専用プロジェクト限定で：<br>- `roles/run.admin`<br>- `roles/cloudscheduler.admin`<br>- `roles/storage.admin`<br>- `roles/artifactregistry.admin`<br>- `roles/secretmanager.admin`<br>- `roles/iam.serviceAccountUser`（上記実行用 SA の利用。SA 作成まで開発側で行う場合のみ `roles/iam.serviceAccountAdmin`、請求アカウント保持者側で事前作成すれば不要）<br>- `roles/logging.viewer`<br>- `roles/serviceusage.serviceUsageAdmin`（API 有効化用） | **`roles/owner`、`roles/billing.admin`、`roles/billing.user`、他プロジェクトへの権限** |

---

## 5. 停止・削除の手順と、消したことの確かめ方

### 5-1. 一時的に止める（構成を残したまま稼働を抑える）

1. **受け口を閉じる**（もし公開設定を付けていた場合、未認証アクセスを外す）：
   ```bash
   gcloud run services remove-iam-policy-binding <SERVICE_NAME> \
     --region=asia-northeast1 --project=<PROJECT_ID> \
     --member="allUsers" --role="roles/run.invoker"
   ```
2. **定期更新を止める**（Cloud Scheduler を一時停止）：
   ```bash
   gcloud scheduler jobs pause <SCHEDULER_JOB_NAME> \
     --location=asia-northeast1 --project=<PROJECT_ID>
   ```
   > **注意**：Cloud Scheduler は「一時停止」でも無料枠（3 ジョブ）の 1 件として数えられます。完全に課金対象から外すには下の削除を行います（[Cloud Scheduler pricing](https://cloud.google.com/scheduler/pricing)）。
3. **最小台数が 0 であることを確認する**：
   ```bash
   gcloud run services update <SERVICE_NAME> \
     --region=asia-northeast1 --project=<PROJECT_ID> --min-instances=0
   ```

### 5-2. 資源を全部消す（プロジェクトは残す場合）

Cloud Run を消しても、Cloud Storage・Artifact Registry・Secret Manager・Cloud Scheduler が残ると小額課金が続くため、すべて削除します。

```bash
PROJECT_ID="<検証専用プロジェクトID>"
REGION="asia-northeast1"

# 1. Cloud Scheduler
gcloud scheduler jobs delete <SCHEDULER_JOB_NAME> --location="$REGION" --project="$PROJECT_ID" --quiet

# 2. Cloud Run サービス・Job
gcloud run services delete <SERVICE_NAME> --region="$REGION" --project="$PROJECT_ID" --quiet
gcloud run jobs delete <JOB_NAME> --region="$REGION" --project="$PROJECT_ID" --quiet

# 3. Cloud Storage（定義ミラーバケットを中身ごと削除）
gcloud storage rm --recursive "gs://<BUCKET_NAME>" --project="$PROJECT_ID"

# 4. Artifact Registry リポジトリ
gcloud artifacts repositories delete <REPO_NAME> --location="$REGION" --project="$PROJECT_ID" --quiet

# 5. Secret Manager の鍵
gcloud secrets delete <SECRET_NAME> --project="$PROJECT_ID" --quiet

# 6. 作成した専用サービスアカウント
for sa in clamav-scanner-sa clamav-updater-sa clamav-scheduler-sa; do
  gcloud iam service-accounts delete "${sa}@${PROJECT_ID}.iam.gserviceaccount.com" --project="$PROJECT_ID" --quiet
done
```

- **ログについて**：Cloud Logging の `_Default` ログバケットは 30 日で自動消滅します（無料枠 50 GiB 内）。不要なログを直ちに消したい場合は、ログ ルーターの同期先停止または `gcloud logging logs delete` を行います。プロジェクトごと削除する場合は一括で無効化されます。

### 5-3. プロジェクトごと消す場合の手順と注意点

検証専用プロジェクトに分離していれば、検証完了後に **プロジェクトごとシャットダウン（削除）** するのが最も確実です（[Shutting down projects](https://cloud.google.com/resource-manager/docs/creating-managing-projects#shutting_down_projects)）。

- **画面操作**：Google Cloud コンソール → 左メニュー **IAM と管理** → **設定** → **シャットダウン** → プロジェクト ID を入力して確定。
- **コマンド**：`gcloud projects delete <PROJECT_ID>`
- **注意点（消すと残るもの／残らないもの）**：
  - **即座に止まるもの**：Cloud Run・Job・Scheduler 等の全稼働と課金、請求先アカウントとの紐づけ。
  - **残るもの（要注意）**：
    - 削除前に発生済みの未精算料金（通常の請求日に精算）。
    - **30 日間の復元猶予（`DELETE_REQUESTED`）**：この間はプロジェクト作成枠（クォータ）を 1 件消費し続け、強制的な即時完全消去はできません。
    - 使った **プロジェクト ID は永久に再利用不可**。
    - **請求先アカウント本体（支払い情報）はそのまま残る**（他プロジェクトに影響なし）。

### 5-4. 消したことの確かめ方

削除後、次のコマンドがすべて空（または `DELETE_REQUESTED`）であることを確認し、数時間〜翌日にコンソールの **お支払い → レポート** で対象プロジェクトの新規増分が 0 になっていることを確認します。

```bash
PROJECT_ID="<検証専用プロジェクトID>"
REGION="asia-northeast1"

gcloud run services list --region="$REGION" --project="$PROJECT_ID"
gcloud run jobs list --region="$REGION" --project="$PROJECT_ID"
gcloud scheduler jobs list --location="$REGION" --project="$PROJECT_ID"
gcloud storage ls --project="$PROJECT_ID"
gcloud artifacts repositories list --location="$REGION" --project="$PROJECT_ID"
gcloud secrets list --project="$PROJECT_ID"
gcloud iam service-accounts list --project="$PROJECT_ID"
# プロジェクト削除した場合は lifecycleState: DELETE_REQUESTED を確認
gcloud projects describe "$PROJECT_ID" --format="value(lifecycleState)"
```

---

## 6. 役割分担（開発側でできること／請求アカウント保持者にしかできない操作）

| 区分 | 作業内容 | 具体的な画面・操作名（請求アカウント保持者側） |
| --- | --- | --- |
| **請求アカウント保持者（理人さん）にしかできない操作** | 1. 既存プロジェクト・請求先アカウントの確認 | [お支払い](https://console.cloud.google.com/billing) → **アカウント管理** / **マイ プロジェクト**（英語：`Account management` / `My Projects`） |
| | 2. 支払い登録（未登録の場合のみ） | [お支払い](https://console.cloud.google.com/billing) → **アカウントを作成**（`Create account`）→ 国「日本」選択 → **続行** → お支払いプロファイルとカード入力 → **保存**（後から追加は **お支払い方法** → **お支払い方法を追加**）。参考：[Create a new Cloud Billing account](https://cloud.google.com/billing/docs/how-to/create-billing-account) / [Payment methods](https://cloud.google.com/billing/docs/how-to/payment-methods) |
| | 3. 検証専用プロジェクト作成と請求紐づけ | 上部プロジェクト選択 → **新しいプロジェクト**（`New Project`）→ プロジェクト名入力・請求先アカウント選択 → **作成**。既存プロジェクトに紐づける場合は **お支払い → マイ プロジェクト** → 対象行の `︙` → **請求先を変更**（`Change billing`）。参考：[Modify project billing](https://cloud.google.com/billing/docs/how-to/modify-project) |
| | 4. 予算通知の作成（アラートのみ） | [お支払い → 予算とアラート](https://console.cloud.google.com/billing/budgets) → **予算を作成**（`Create budget`）→ 範囲を検証専用プロジェクトに限定 → 予算額（例：1,000 円）と通知しきい値（50%・80%・100%）を設定 → **完了**（※自動停止はしない）。参考：[Create budgets](https://cloud.google.com/billing/docs/how-to/budgets) |
| | 5. 開発側への最小権限の付与（構築を任せる場合） | 検証専用プロジェクトを選択 → **IAM と管理 → IAM** → **アクセス権を付与**（`Grant access`）→ 第 4 章の最小ロールのみ付与して **保存**（`オーナー` と請求系ロールは付けない） |
| | 6. 最終的な請求無効化・プロジェクト削除 | 請求無効化：**お支払い → マイ プロジェクト** → 対象行 `︙` → **課金を無効にする**（`Disable billing`）。<br>プロジェクト削除：**IAM と管理 → 設定** → **シャットダウン**（`Shut down`） |
| **開発側でできること**（権限付与後） | - サービスコード・Dockerfile・合成データ単体試験の作成（ローカル／リポジトリ）<br>- 検証専用プロジェクト内での API 有効化・定義ミラーバケット／Artifact Registry／Secret Manager 作成<br>- Cloud Run サービス・更新 Job・Cloud Scheduler の配備（`asia-northeast1`・最小 0・最大 1・同時実行 1・IAM 認証必須）<br>- 合成画像と EICAR での動作確認・低温起動時間とメモリ実測・ログ非漏洩確認<br>- 検証後の資源削除（Cloud Run / Job / Scheduler / Storage / Registry / Secret） | —（請求アカウント・支払い設定・予算・他プロジェクトには一切触れない） |

---

## 7. 今回やらないことと、判断する人

| 今回やらないこと | 誰の判断で進むか | 進む条件（前提） |
| --- | --- | --- |
| **新しい Google Cloud プロジェクトの作成** | 理人さん（共同開発者） | 本計画書の内容・試算・停止削除手順の確認後 |
| **支払い設定・請求紐づけ・予算通知の作成** | 理人さん（請求アカウント保持者） | 既存請求アカウントの確認と本計画書の確認後 |
| **Cloud Run・Job・Scheduler・Storage 等の作成・配備** | 理人さん＋健太さん（オーナー） | 専用プロジェクト準備完了・権限付与後（合成画像と EICAR の単体検証まで） |
| **検証 Worker との接続・D1 `802` の適用** | 健太さん（オーナー）＋理人さん | 単体検証の合格（30 秒内応答・ログ安全・エラー系確認）、D1 番号確認・バックアップ・dry-run 後の個別承認 |
| **実際の写真（顧客データ）の送信** | 健太さん（オーナー）＋理人さん | 単体検証とは別の判断（データ保護・取り扱い方針の合意後） |
| **本番環境への接続・配備** | 健太さん（オーナー）＋理人さん | 検証環境での全工程完了後の別判断（今回スコープ外） |
