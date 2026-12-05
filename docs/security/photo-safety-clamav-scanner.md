# 写真の安全確認：ClamAV スキャナー設計

用途：PR #314 の写真再確認に接続する外部検査の設計案。説明（未実装・未承認）、確認日：2026-12-01。対象は検証環境のみ。
検証環境の構成・試算・権限・停止削除手順の計画は [ClamAV 検証環境の Google Cloud 構成・試算・運用計画](photo-safety-clamav-gcp-plan.md) を参照してください。

## 全体の形

理人さんの判断により、専用 ClamAV サービスを第一候補とする。Worker が R2 の写真を読み、HTTPS で Cloud Run 上の薄い HTTP アダプターへ送り、アダプターが ClamAV に渡して同期応答する。写真の再確認では元画像の内蔵検査と派生画像の一致を確認し、外部には審査用画像全体（最大 8 MiB）を送る。承認時にも再検査する。通常のファイル再試行には先頭 256 KiB のみを送る経路があるため、この設計を他の用途に流用して全体を検査済みと見なさない。

[Google Cloud の公式構成](https://docs.cloud.google.com/architecture/automate-malware-scanning-for-documents-uploaded-to-cloud-storage) は Cloud Storage のアップロードを契機に Cloud Run と ClamAV で非同期検査する参考例で、定義のミラーも使う。本設計は写真を Cloud Storage に置かず、既存 Worker の同期 HTTP 契約に合わせる独自設計である。[公式の配備例](https://docs.cloud.google.com/architecture/automate-malware-scanning-for-documents-uploaded-to-cloud-storage/deployment) をそのまま配備しない。

## 接続と結果

- `POST` の本文は画像の生バイト列。`Content-Type` と `x-file-scan-mime` は MIME、`x-file-scan-filename` は URL エンコードされた名前、`x-file-scan-size` は元のバイト数。アダプターは上限・サイズ一致を検証し、全文を検査できない場合は失敗とする。
- Worker は `external_secret_ref` が指す環境変数の値を `Authorization: Bearer <鍵>` に入れる。Cloud Run の口は TLS 上で十分長いランダムな鍵を検証し、不一致・欠落を拒否する。鍵は Secret Manager 等で管理し、ログ・DB・文書に値を書かない。Cloud Run の IAM 認証用 ID トークンとは別物であり、現行 Worker は ID トークンを発行しない。公開到達可能なサービスでアプリ側 Bearer 認証を必須にし、レート制限等を配備前に設計・検証する。
- 設定例（架空の値）：`FILE_SCAN_ALLOWED_PAIRS=scanner-abc.a.run.app=FILE_SCAN_SECRET_CLAMAV`。複数組はカンマ区切り。1ホスト1鍵・1鍵1ホスト、競合は無効。公開ホストの HTTPS、既定ポート、URL 内の認証情報なし。リダイレクトは拒否。
- 対象アカウントの `file_scan_configs` は `external_provider=clamav`、`external_endpoint_url=https://scanner-abc.a.run.app/scan`、`external_secret_ref=FILE_SCAN_SECRET_CLAMAV`、`external_timeout_ms=30000` を案とする。実際のホストと鍵名は配備時に決定。鍵自体は Worker の同名 secret に入れる。設定の許可だけでは鍵の存在は保証されないため、欠落も実接続試験で確認する。
- HTTP 2xx JSON `{"verdict":"clean"}` は検査成功、感染検出は `{"verdict":"quarantined"}` に変換する。Worker は後者を隔離・`external_flagged` として記録する。ClamAV の error・unknown、定義の期限切れ、サイズ超過、認証失敗は非 2xx とし、clean に変換しない。現行 Worker はそれら、未知 JSON、通信失敗を再試行可能なエラーとして扱う。
- 写真再確認は全体 40 秒以内、外部呼び出しは設定値・30 秒・残り時間の最小値（最低 1 秒）。一般の呼び出しは設定値（未指定時 10 秒、最低 1 秒）で、一般的な上限はコードで固定されていない。サービスは余裕を持って応答するよう実測する。停止・時間切れ・判定不能時、写真再確認の操作は 409 `PHOTO_SAFETY_PENDING` で止め、公開可能としない。通常再試行の pending 等の扱いは写真再確認と区別する。

## 画像の保管とログ

画像はメモリ内で扱い、サービス側の Cloud Storage や永続ディスクに保存しない。一時ファイルが必要な実装ならメモリ上の一時領域を使い、成功・失敗・中断時に直ちに消す。容量上限、同時実行数、タイムアウト時の後片付けを検証し、クラッシュ時はインスタンス破棄で消える構成とする。R2 の既存保存とは別の話である。

Cloud Storage は署名ミラー専用の非公開バケットとし、画像用バケットを作らない。サービスアカウントに必要最小限の読み取りのみを付ける。ログには件数・結果分類・所要時間・定義の経過時間などだけを記録し、画像・ファイル名・個人情報・鍵・リクエスト本文・URL のクエリを記録しない。Cloud Run の自動リクエストログ、プロキシ、例外やトレースも含めてクエリや認証値が残らないことを配備前に確認し、必要な除外・保持期間・アクセス権を設定する。監査に必要なログまで無条件に消さない。

## 定義の更新

Cloud Run Job と Scheduler を用い、専用の更新役で freshclam を 1 日 4 回（6 時間ごと）実行し、成功した定義を非公開 Cloud Storage ミラーへ原子的に公開する案。スキャン側は起動時と要求時にミラーの版・取得時刻と実際に読み込んだ定義を確認し、変更時に安全に再読込する。定義の実際の発行日時が 24 時間を超える、取得・検証・読込に失敗する、時刻を確認できない場合は error として止めて監視通知する。最終成功時刻だけの更新で古い定義を新しいと誤認しない。更新役の停止・失敗も監視する。6 時間・24 時間は設計上の仮値で、配備前に ClamAV の配布制限と運用条件を確認する。

## 月額の概算

仮に月 1,000 枚、平均 2 MiB、1 枚につき再確認と承認の 2 回、1 回あたり起動込み 10 秒、1 vCPU・2 GiB、同時実行 1、米国 Tier 1 のリクエスト課金とする。20,000 vCPU 秒・40,000 GiB 秒、2,000 リクエストは [Cloud Run の無料枠と料金](https://cloud.google.com/run/pricing) 内の目安で、サービス分は約 $0。最小インスタンス 0 で未使用時は 0 台にするが、起動時間や定義読込が 30 秒の制約を超えないか実測が必要。更新 Job は別途稼働・課金され、0 台でも定期更新は無料とは限らない。

ログは 1 リクエスト 2 KiB なら約 4 MiB/月で [Cloud Logging の無料枠](https://cloud.google.com/stackdriver/pricing) 内の目安。画像受信は約 4 GiB/月、応答は小さく、インターネット向け送信・定義取得・ミラーへの通信は経路と地域で別途課金され得る（[ネットワーク料金](https://cloud.google.com/vpc/network-pricing)）。定義ミラーの保存・操作、Job、Scheduler、Artifact Registry、Cloudflare 側の転送、他サービスによる無料枠の共有を含めた総額は未確定。小規模時は概ね月 $0〜数ドルを仮置きし、リージョン・実測時間・定義の容量・請求対象を確定して計算機で再見積もりする。予算通知を設定する。

## 検証への工程（各工程で個別に承認）

1. サービス・更新役を作成。認証、サイズ、感染テスト用 EICAR、エラー、古い定義、低温起動、ログと削除を確認。
2. 検証 Worker の鍵と許可設定、対象アカウントの設定を入れる。鍵を表示・記録しない。
3. 検証 D1 の 802 は対象・バックアップ・状態・番号を確認し dry-run 後、番号ごとの承認を得て適用する。
4. クリーンな作業ツリー、対象 SHA、CI と配備ゲートを確認して Worker を配備する。
5. 検証環境で写真 1 枚を通し、正常・失敗時の 409・人の審査まで確認する。感染や期限切れ等の異常系は安全な試験データで別途確認する。

この文書は各工程の実行許可ではない。本番は対象外。802 の適用と接続は設計および各工程の確認後に進める。

## ClamAV が見ないもの

ClamAV は既知の不正なファイルを検査するもので、完全な安全を保証せず、掲載内容の適切さも判定しない。掲載してよいかの最終判断は引き続き人が行う。
