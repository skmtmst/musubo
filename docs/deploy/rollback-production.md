> 文書：本番で問題が出たときに前の版へ戻す手順書｜区分：今の説明｜最終確認：2026-12-28（日本時間）

# 本番で問題が出たときに前の版へ戻す手順書

読む人：運用の担当者、司令塔、本番の作業担当者。
目的：本番で問題が出たときに、**被害が広がるのを止め、安全に前の版へ戻し、二重送信や二重返金などの二次事故を防ぐ**ための手順を1つにまとめる。

- **本番のコード切り戻し・環境変数（secret 含む）変更・DB 復元は、必ず理人さん（Masato）の明示承認と担当指定を得て行う。** この手順書を読んだこと自体は実行の承認ではない。
- **DB（データベース）を復元地点へ巻き戻す操作は最後の手段であり、理人さんとケンタさんの両方の判断が要る。**
- このリポジトリは公開リポジトリのため、鍵の値・アカウントの ID・データベースの ID・個人情報は書かない。Slack や公開 Issue にも秘密値・お客さまの本文・クエリ付き URL を貼らない。
- 漏えいの疑いや不正アクセスの対応を並行する場合は [事故が起きたときの手順](../security/INCIDENT-RUNBOOK.md) も同時に開く。排他と承認の原則は [デプロイ安全ゲートと排他運用](../DEPLOY-GATE.md) に従う。

---

## 1. 戻すか決める目安と、最初の5分でやること

### 1-1. 前の版へ戻すか決める目安

直前の本番配備や設定変更のあと、次のような状態が出てすぐには直せない場合は、原因の調査を完了するまで待たず「止める・前の版へ戻す」判断に入る。

- **止まった**：管理画面やログインが開かない、お客さまの LINE 画面（LIFF）が開かない、予約の受付・LINE の受信・返信が止まった、Worker のエラーが続いて業務ができない。
- **違う人へ届いた**：メッセージや通知が、本来送る相手ではない友だちや別の店舗のお客さまへ届いた（または届き続けている）。
- **お金がずれた**：決済・予約金・月謝・回数券・請求・返金などの金額や状態がずれた、または二重に請求・返金されそうになっている。
- **記録が壊れる**：予約の枠数・台帳の表示・来店スタンプの数などが誤った値に書き換わる。

> **戻す前に必ず確認する例外**
> - 第4節の「前の版へ戻してはいけない例」（来店スタンプの新方式オン後など）に当たる場合は、古いコードへ戻すとデータが壊れるため、機能スイッチをオフにして修正版を出す。
> - セキュリティの穴が見つかり、**戻す先の古い版にも同じ穴がある**場合は、古い版へ戻しても穴は塞がらない。その場合は管理画面の「運用状態」（`/emergency`）や連携トークンの失効などで入口を止める処置を優先する。

### 1-2. 最初の5分でやること（3つ）

運用担当者・司令塔は、発見から最初の5分で次の3つを行う。

1. **新しい配備と DB 適用を止める**
   - GitHub Actions で新しい本番配備・検証配備・DB マイグレーションを起動しない。すでに順番待ち（queued / waiting）の実行がある場合も、状況が分かるまで新しい変更を重ねない。
   - 誤配信や異常な自動処理が続いている場合は、管理画面に入れる担当者が「運用状態」（`/emergency`）を開き、対象アカウントの一斉配信・シナリオ・リマインダ・自動応答などの該当範囲を停止し、画面を読み直して停止状態になったことを確かめる。1対1の手動返信をしている担当者にも一時中断を伝える。
2. **今動いている版を記録する**
   - 戻す操作を始める前に、「いま本番で何が動いているか」を必ず控える（後から影響範囲と原因を特定するために必要）。
   - **Worker（API・LIFF）の公開版**：`https://api.musubo.jp/admin/version` と `https://api.musubo.jp/api/health` を開き、`git_commit`（40桁の Git SHA）・`version`・`status` を控える。あわせて Cloudflare 上の現在の Worker Version ID を控える。
   - **管理画面の公開版**：`https://admin.musubo.jp/version.json` を開き、`git_commit`（40桁の Git SHA）を控える。あわせて Cloudflare Pages の現在の Deployment ID を控える。
   - **直前の作業記録**：直前に動かした GitHub Actions の実行 URL（run ID）と、直前に DB マイグレーションを当てていた場合はその番号および復元点（Time Travel ブックマーク）の保管先を確認する。
3. **関係者へ知らせる**
   - **理人さん・ケンタさん・司令塔**へ直ちに連絡する（返事がなければ非公開の連絡帳にある電話など別経路へ切り替える）。
   - 「発見時刻（日本時間）」「起きている症状」「被害が継続中か」を共有し、**判断役・操作役・記録役**の3役を決める。

---

## 2. コードだけ戻す場合（管理画面・Worker・LIFF）

DB の変更を伴わない配備（または第3節の「足しただけの DB 変更」で古いコードと互換性がある場合）は、コードを前の正常な版へ戻す。

### 2-1. 必ず「同じ版の組」でそろえて戻す

本番の画面とプログラムは、次の組み合わせで動いている（設定の正本は `apps/worker/wrangler.toml` と `.github/workflows/deploy-cloudflare-production.yml`）。

| 部品 | 動いている場所（本番名） | 公開 URL | 戻るときの単位 |
| --- | --- | --- | --- |
| **管理画面** | Cloudflare Pages（`nen-line-admin-98712679`） | `https://admin.musubo.jp` | Pages の Deployment（40桁 Git SHA） |
| **Worker**（API・受信・自動処理） | Cloudflare Workers（`nen-line`） | `https://api.musubo.jp` | Worker の Version ID（40桁 Git SHA） |
| **お客さまの画面（LIFF）** | Worker の静的配信（`apps/worker/wrangler.toml` の `[assets]` / `dist/client`） | `https://api.musubo.jp` | **Worker と一体で同じ版に戻る** |

- **LIFF についての重要な事実**：コード上、本番の LIFF は独立した Pages プロジェクトではなく、`Deploy Cloudflare Worker`（`.github/workflows/deploy-cloudflare-worker.yml`）の `pnpm --filter worker build` でビルドされ、Worker（`nen-line`）の静的アセットとして一体で配備されている（`LIFF_PAGES_PROJECT = ""`、`LIFF_PUBLIC_URL = "https://api.musubo.jp"`）。そのため、**Worker を前の版へ戻せば LIFF も自動的にその版の組へ一緒に戻る**。
- **管理画面と Worker は別々に配備される**：Worker（＋LIFF）だけ戻して管理画面が新しいまま（またはその逆）になると、画面が呼ぶ API と Worker の受け口が食い違ってエラーになる。**必ず管理画面と Worker（＋LIFF）が「同じ 40桁の Git SHA」の組になるようにそろえて戻す。**

### 2-2. 本番配備 workflow の仕様と切り戻し時の制約

コードで確認できる本番配備の workflow は次のとおり。

- **親 workflow**：`Deploy Cloudflare Production`（`.github/workflows/deploy-cloudflare-production.yml`）
  - 起動方法：`main` ブランチに対する手動 `workflow_dispatch` のみ（排他グループ `cloudflare-production`、`queue: max`、`cancel-in-progress: false`）。
  - 入力項目（4つ）：
    1. `operations_paused`（boolean、必須、既定 `false`）：予約・通知の一時停止と復旧計画を確認済みなら `true`（`false` のままだと事前検査 `preflight` が拒否して止まる）。
    2. `release_sha`（string、必須）：検証環境で公開照合まで合格した 40桁の Git SHA。
    3. `staging_run_id`（string、必須）：その `release_sha` で Worker と管理画面の両方を検証配備し公開 SHA 照合まで成功した `Deploy Cloudflare Staging`（`.github/workflows/deploy-cloudflare-staging.yml`）の run ID。
    4. `approved_migrations`（string、必須、既定 `'[]'`）：オーナー承認済みの未適用 D1 マイグレーション一覧 JSON。未適用が無ければ `[]`。
  - 内部で順番に呼ばれる子 workflow（すべて `workflow_call` 専用で単独起動は不可）：
    1. `Migrate D1 Production (release child)`（`.github/workflows/migrate-d1-production.yml`）
    2. `Deploy Cloudflare Worker`（`.github/workflows/deploy-cloudflare-worker.yml`）
    3. `Deploy Cloudflare Admin`（`.github/workflows/deploy-cloudflare-admin.yml`、先に Worker の公開 SHA が `release_sha` と一致していることを確かめてから管理画面を配備する）
- **古い SHA をそのまま再投入できない制約（コード確認済み）**：
  - `scripts/deploy/production/preflight.ts`（`verifyReleaseCheckout`）は、指定した `release_sha` が `origin/main` の履歴に含まれるだけでなく、**現在の `origin/main` とファイルの中身（Git tree）が完全一致していること**を強制している。そのため、`main` が新しい版へ進んだまま過去の `release_sha` だけを入力しても `main_tree_mismatch` で停止する。
  - また、この workflow は GitHub のリポジトリ変数 `vars.LINE_HARNESS_CLOUDFLARE_DEPLOY == 'true'` かつ `production` Environment に必須承認者（`required_reviewers`）が設定されているときだけ動く（`AGENTS.md` §0 および `docs/DEPLOY-GATE.md` では新リポジトリの本番配備 workflow は無効・未設定と記録されているが、GitHub 側の現在の変数・Environment 設定の実値はコードからは**未確認**）。

### 2-3. 具体的な戻し方（理人さんの承認後、指定された操作役が実行）

単に「1つ前」を機械的に選ばず、**問題が起きる前に正常稼働していた 40桁の Git SHA** と、それに対応する **Worker Version ID**・**Pages Deployment ID** を先に突き合わせる。

#### 手順A：緊急時に配備済みの正常版へ即座に切り戻す（Cloudflare / Wrangler）

1. **戻す先の Worker Version ID を読み取りで確認する**（変更はまだ起きない）：
   ```bash
   git status --short --branch
   pnpm exec wrangler deployments list --config apps/worker/wrangler.toml
   pnpm exec wrangler versions list --config apps/worker/wrangler.toml
   ```
   Cloudflare 管理画面（Workers & Pages → `nen-line` → Deployments）でも履歴を確認し、戻したい **40桁の Git SHA（`BUILD_GIT_COMMIT`）** と一致する正常な **Version ID** を特定する。
2. **Worker（＋LIFF）を前の版へ戻す**：
   リポジトリ（および親リポジトリがある場合は両方）の作業ツリーがクリーンで、ローカル HEAD が `origin/main` と一致していることを確認した上で、承認された担当者が実行する。
   ```bash
   pnpm exec wrangler rollback <確認した正常なVersion-ID> --config apps/worker/wrangler.toml
   ```
   （または Cloudflare 管理画面の `nen-line` → Deployments から該当 Version を選んで Rollback する。LIFF もこの操作で同じ版へ一緒に戻る。Worker の切り戻しでは D1・R2・secret は戻らない）。
3. **管理画面（Pages）を同じ 40桁の Git SHA の版へ戻す**：
   - Cloudflare 管理画面の Workers & Pages → `nen-line-admin-98712679` → Deployments を開き、Worker を戻した先と**同じ 40桁の Git SHA（`main` ブランチ）**の正常な本番 Deployment を選んで Rollback する（※Cloudflare Pages 上の過去 Deployment の保持状態と画面上の Rollback 実行権限はコードからは**未確認**）。
   - 画面からの Rollback が使えない場合は、下の手順Bで同じ 40桁 SHA の管理画面ビルド（`apps/web/out`、`version.json` の `git_commit` が同じ SHA のもの）を本番 Pages へ配備してそろえる。

#### 手順B：`main` ブランチごと前の版の中身へ戻して配備し直す

緊急切り戻し（手順A）が使えない場合、および手順Aで応急復旧した後に GitHub の `main` ブランチとのずれを解消する場合は、次を行う。

1. 問題の原因となった変更を取り消す（revert）専用ブランチを作り、必須検査を通して `main` 宛ての PR を作成し、理人さんの承認を得て統合する。
2. これにより `origin/main` の中身を安全な状態にそろえた上で、有効化されている正規の本番配備経路（`Deploy Cloudflare Production` が有効かつ検証合格 `staging_run_id` がある場合はその workflow、無効な間は理人さんが承認した本番配備手順）で Worker（＋LIFF）と管理画面を同じ SHA で配備する。
3. **注意**：手順Aだけで終えて `main` ブランチに壊れたコードを残すと、次の本番配備で同じ障害が再発するため、必ず `main` ブランチの修正または revert まで完了させる。

### 2-4. 戻した後の確かめ方

戻す操作を終えたら、次の4点をすべて確かめるまで「復旧完了」にしない。

1. **公開中の SHA と稼働状態の照合（ログイン・秘密値不要）**：
   リポジトリ直下で次の読み取りコマンドを実行し、Worker と管理画面の両方が**戻した同じ 40桁 SHA** を返し、`/api/health` が正常（`status: "ok"`）であることを確認する。
   ```bash
   node scripts/deploy/verify-public-build.mjs https://api.musubo.jp <戻した40桁SHA> https://admin.musubo.jp <戻した40桁SHA>
   ```
   ブラウザや `curl` で直接見る場合は、次の3つがすべて同じ 40桁 SHA になっていることを確かめる。
   - Worker 版表示：`https://api.musubo.jp/admin/version` の `git_commit`
   - Worker 稼働確認：`https://api.musubo.jp/api/health` の `data.status`（`ok`）と `data.git_commit`
   - 管理画面 版表示：`https://admin.musubo.jp/version.json` の `git_commit`
2. **配備率 100% の確認**：
   `pnpm exec wrangler deployments list --config apps/worker/wrangler.toml` または Cloudflare 管理画面で、切り戻した Worker Version が **100%** になっており、Pages `nen-line-admin-98712679` の本番（canonical deployment）も同じ SHA になっていることを確認する。
3. **実画面での動作確認**：
   - 管理画面（`https://admin.musubo.jp/login`）でログインでき、主要な一覧（友だち・受信箱・予約・配信予約）がエラーなく開くこと。
   - お客さまの画面（LIFF）が開き、表示崩れや通信エラーが出ないこと。
   - 直前に起きていた不具合やエラーの増加が止まっていること。
4. **30分間の経過観察**：
   定期処理（cron：1分ごと・5分ごと等）で動く配信やリマインダ、Webhook の受信で新しいエラーが出ていないか、30分ほど様子を見る。

---

## 3. DB（データベース）を変えた後の場合

直前の配備で D1 データベース（本番名 `nen-line`）にマイグレーションを当てていた場合は、**変更の種類によって戻し方が変わる**。手当たり次第の SQL 実行や再適用は絶対にしない。

現在の未適用・適用状況を読み取りだけで確かめる方法：
- GitHub Actions の **`Migrate D1`**（`.github/workflows/migrate-d1.yml`、`main` ブランチ）は、`operation=migrate`・`environment=production`・`mode=dry-run` のときだけ読み取り専用で未適用一覧を確認できる（本番への `apply` は単独では動かない。新リポジトリでのこの workflow の有効／無効設定はコードからは**未確認**）。
- 手元からは `pnpm exec tsx scripts/deploy/migrate.ts status production` で読み取り確認ができる。

### 3-1. 新しい表や列を「足しただけ」の変更

- このリポジトリの通常のマイグレーション（`scripts/check-migrations.ts` が検査する追加のみの方針）は、新しい表の追加や、`NULL` 可または `DEFAULT` 付きの列追加で作られている。
- **足しただけの変更であれば、DB はそのままにして第2節の「コードだけ戻す」手順で前の版へ戻せる。** 古いコードは新しく足された表や列を読み書きしないため、そのまま動く。
- ただし、新しい版が動いていた間に「新しい表・新しい列だけ」へ保存された記録がある場合は、古い版へ戻している間は画面から見えなくなるため、その間に何が保存されたかを控えておく。

### 3-2. 表を作り直した変更・消した変更・既存データを書き換えた変更

- SQLite の制約変更などのために `-- migration-policy: table-rebuild` を付けて**表を作り直した変更**、列や表を消した変更、既存の行の意味や値を書き換えた変更を当てた後に、**コードだけ前の版へ戻すと、古いコードが前提としていた表・列・制約と食い違ってエラーになったりデータが壊れたりし得る**。
- 当てた SQL ファイル（`packages/db/migrations/<番号>_<名前>.sql`）を必ず開き、古いコードがそのままで動くかを技術担当が確認する。
- コードだけ戻すと壊れる場合は、「今の DB の形のまま不具合だけを直す修正版を急いで出す（前進修正）」を第一に検討する。それがどうしてもできない場合だけ、次の復元地点（Time Travel）を検討する。

### 3-3. 復元地点（D1 の Time Travel）へ戻す場合（最後の手段）

D1 には「当てたマイグレーション1件だけを取り消す（down マイグレーション）」機能がない。DB そのものをマイグレーション適用前の状態へ戻す手段は **D1 の Time Travel** による時点復元になる（`Deploy Cloudflare Production` の子 `Migrate D1 Production` で適用した場合は、書き込み直前に Time Travel のブックマーク取得と非公開 R2 への暗号化 SQL バックアップが行われる）。

- **なぜ最後の手段か（データが消える危険）**：
  - 復元地点（ブックマーク）へ DB を巻き戻すと、**その復元地点より後に本番へ入った予約・決済記録・友だち追加・受信／送信メッセージ・スタンプなどのデータもすべて一緒に消える**。
  - 一方で、外部サービス（LINE で送信済みのメッセージ、Stripe で決済済みの請求・返金）や R2（画像 `nen-line-images`、予約メール原文 `musubo-raw-mail`）、Worker の secret は一緒には巻き戻らないため、外部の実態と DB の間にずれが生じる。
- **理人さんとケンタさんの判断が必須**：
  - 本番 D1 の Time Travel 復元は**最後の手段**とし、「いつ時点の復元点か」「その間に何件の予約・決済・メッセージが入っており、何が失われるか」「現在の状態の控えを取ったか」を確認した上で、**理人さんとケンタさんの両方の判断**を必ず得る。
  - 実行も理人さんの明示承認と担当指定のもと、対象 DB 名（`nen-line`）と復元点ブックマークを2人で照合し、新しい書き込みや自動配信を止めた状態で行う。
- **確認と復元のコマンド**：
  - 読むだけの復元点確認：
    ```bash
    pnpm exec wrangler d1 time-travel info nen-line --config apps/worker/wrangler.toml
    ```
  - 承認後の復元実行（作業ツリーがクリーンで `origin/main` と一致していることを確認してから実行）：
    ```bash
    pnpm exec wrangler d1 time-travel restore nen-line --config apps/worker/wrangler.toml --bookmark=<確認した復元点>
    ```
  - 実行時に画面へ返ってくる「復元前のブックマーク」も、万一に備えて非公開の記録へ必ず控える。
  - Time Travel の保持期間は Cloudflare の契約プランによって無料7日／有料30日と異なる（本番アカウントの現在の契約プラン上の保持日数はコードからは**未確認**のため、Cloudflare 管理画面で確認する）。

---

## 4. 前の版へ戻してはいけない例

DB に新しい形式の記録が書き込まれた後は、古いコードへ戻すと整合性が壊れる機能がある。代表例として次を必ず守る。

### 来店スタンプの新しい記録の仕組み（migration 843・`VISIT_STAMP_MILESTONE_ENABLED`）

- **仕組みの概要**：
  - `packages/db/migrations/843_visit_stamp_milestone_cards.sql` と Worker の環境変数 `VISIT_STAMP_MILESTONE_ENABLED` は、来店スタンプを紙のスタンプカードと同じ決まり（特典を使っても押印数が減らず残り、発行済みカード単位で進み具合と特典を管理する方式：`reward_rule = 'milestone'`）で記録する仕組みである。
  - `VISIT_STAMP_MILESTONE_ENABLED` を `"true"`（オン）にすると、定期処理（`apps/worker/src/cron/scheduled.ts` から呼ばれる `upgradeLegacyStampPrograms`）やカードの保存処理によって、既存のカード組が旧方式（`balance`）から新方式（`milestone`）の版へ順次切り替わり、`visit_stamp_issued_cards` や `visit_stamp_issue_allocations` などの新しい表に記録が作られる。
- **絶対に守る決まり**：
  - **本番で一度でも `VISIT_STAMP_MILESTONE_ENABLED` をオンにした後は、migration 843 に対応していない古い版のコードへ戻してはいけない。** 古い版のコードは `milestone` 方式に切り替わったカードや新しい発行記録を扱えないため、お客さまのスタンプ数や特典の記録が壊れる。
  - オンにした後に問題が出た場合は、古い版へコードを巻き戻すのではなく、**まず `VISIT_STAMP_MILESTONE_ENABLED` をオフ（`"false"` または未設定）にして自動切り替えと新方式の操作を止め、843 に対応したまま直しのコードを出して解決する**。
- **今の状態**：
  - 検証環境（`apps/worker/wrangler.staging.toml`）では `VISIT_STAMP_MILESTONE_ENABLED = "true"`（オン）。
  - **本番（`apps/worker/wrangler.toml`）では、今はオフ（設定なし）。** ※Cloudflare 管理画面上で直接変数が追加されていないかは、本番作業の前に念のため確認する（管理画面側の実設定はコードからは**未確認**）。

---

## 5. 戻した後の後始末

前の版へ戻した（または DB を復元した）直後は、画面上の記録と外部サービスの実際の結果がずれていることがある。**二次事故を防ぐため、次の原則を全員で守る。**

1. **送り直し・返金・押印のやり直しを、二重にならないか確かめるまで絶対に押さない**
   - **配信・通知の送り直し（再送・再開）**：エラーが出ていたり DB を巻き戻したりしていても、LINE 側ではすでにメッセージが受け付けられてお客さまへ届いている（「結果不明」なだけの）場合がある。LINE 公式アカウントの送信実績や配信履歴と突き合わせ、まだ届いていない相手が確定するまで再送・一括再開を押さない。お詫び文を慌てて一斉送信することもしない。
   - **決済・予約金の返金や再請求**：Stripe 側ですでに決済完了または返金完了しているのに、管理画面側だけ未反映・巻き戻しになっている場合がある。Stripe 管理画面のイベント・決済履歴と1件ずつ照合し、二重返金・二重請求にならないことを人が確かめて承認するまで操作しない。
   - **来店スタンプ・マイルの押印や付与のやり直し**：友だち詳細やスタンプ履歴・予約の来店記録を突き合わせ、すでに押印済みでないことを確かめるまで手動付与や再実行を押さない。
2. **停止していた機能の再開は段階的に行う**
   - Worker のエラーが消えただけで、止めていた配信や決済を一度に全部再開しない。未処理分・結果不明分の照合を終えてから、判断役が再開する範囲と時刻を決める。
3. **GitHub の `main` ブランチと記録を整える**
   - Cloudflare / Wrangler で緊急切り戻しを行った場合は、GitHub の `main` ブランチも実際の公開版と矛盾しない状態（revert PR または修正 PR の統合）に整え、次の配備で壊れた版が再び出ないようにする。
   - 何が起き、どの版からどの版へ戻し、誰が承認して何を確認したかを非公開の事故記録に残す。

---

## 6. 1枚で見られる確認表

作業時はこの表を非公開の作業メモへ写し、上から順に**時刻（日本時間）・担当した人・結果**を書き込みながら進める。
（※具体的な復元点ブックマークの実値・秘密値・お客さまの個人情報を書き込んだ表は、公開 Issue や公開チャットへ貼らないこと）

| # | 段階 | 確認・実施すること | やった時刻（JST） | やった人 | 結果・控え（SHA / ID / 判断） |
| --- | --- | --- | --- | --- | --- |
| 1 | 最初の5分 | 新しい配備と DB 適用の起動を止めた（必要に応じ `/emergency` で送信停止・手動返信担当へ中断連絡） | `____-__-__ __:__` | | |
| 2 | 最初の5分 | 戻す前の公開版を記録した（Worker `/admin/version`・`/api/health` の SHA と Version ID、管理画面 `/version.json` の SHA と Deployment ID、直前 run ID） | `____-__-__ __:__` | | |
| 3 | 最初の5分 | 理人さん・ケンタさん・司令塔へ連絡し、判断役・操作役・記録役を決めた | `____-__-__ __:__` | | |
| 4 | 戻す前の判断 | 戻してはいけない条件（来店スタンプ 843 / `VISIT_STAMP_MILESTONE_ENABLED` オン後、戻し先の同じ脆弱性）に当たらないことを確認した | `____-__-__ __:__` | | |
| 5 | 戻す前の判断 | 直前の DB 変更の有無を確認した（なし ／ 足しただけ＝コードのみ戻す ／ 表作り直し・削除あり＝前進修正または Time Travel 判断） | `____-__-__ __:__` | | |
| 6 | 承認 | 本番切り戻しの明示承認と担当指定を得た（コード切り戻し＝理人さん承認 ／ D1 Time Travel 復元＝最後の手段として**理人さんとケンタさんの両方の判断**・失う期間の確認） | `____-__-__ __:__` | | |
| 7 | 戻す操作 | （D1 Time Travel が必要な場合のみ）現在の控えを確認し、対象 DB `nen-line` と復元点ブックマークを2人で照合して復元、返却ブックマークを非公開保管した | `____-__-__ __:__` | | |
| 8 | 戻す操作 | Worker（`nen-line`）と LIFF を正常版の Version ID（40桁 SHA）へ戻した | `____-__-__ __:__` | | |
| 9 | 戻す操作 | 管理画面 Pages（`nen-line-admin-98712679`）を Worker と**同じ 40桁 SHA** の版へ戻した | `____-__-__ __:__` | | |
| 10 | 戻した後の確認 | `verify-public-build.mjs`（または3つの公開 URL）で Worker と管理画面が同じ 40桁 SHA で一致し、`/api/health` が `ok`・配備率 100% であることを確認した | `____-__-__ __:__` | | |
| 11 | 戻した後の確認 | 管理画面のログイン・主要画面と LIFF の表示を実ブラウザで確かめ、問題が止まったことを確認した（30分経過観察） | `____-__-__ __:__` | | |
| 12 | 後始末 | 送り直し・返金・押印のやり直しをすぐ押さず、LINE / Stripe / 履歴と照合して二重にならないか確認した | `____-__-__ __:__` | | |
| 13 | 後始末 | 判断役の承認で停止範囲を段階的に再開し、GitHub の `main` ブランチの整合と非公開の記録保存を完了した | `____-__-__ __:__` | | |
