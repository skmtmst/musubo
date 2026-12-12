> 文書：予約完了の来店スタンプ・マイル未付与の調査｜区分：説明｜最終確認：2026-12-10（日本時間）

# 予約完了の自動付与（A66）

## 原因と修正

基準は `f3b92948fa665cc7d9b1a254319f2e7346d2eceb`。検証DB・本番・配備には触れていない。今回のオーナー指示は「予約が完了したら来店スタンプを自動で付ける（サロンも飲食店も）」。店の見た目の型を利用条件にしない。

管理画面の一覧 `use-booking-ledger.ts`・詳細 `use-booking-detail.ts` の完了操作は `bookingApi.decideRequest` から `PATCH /api/booking/admin/requests/:id`（`action: complete`）へ進む。Worker の `register-decisions.ts` が予約を完了にし、来店印を同じ書込みに記録する。予約状態更新のDBトリガーが `visit_stamp_visit_queue` へ積み、`booking.ts` の成功した更新後の処理が `processVisitStampQueue` → `reconcileStampVisit` を呼ぶ。来店ボタンは `/api/booking/admin/bookings/:id/visit` から同じキューへ進む。

#409 の変更を含む列車には `aee6ce7b1c`（完了時の自動押印）と `0654e9e02e`（salon 限定）がある。後者で `accountCustomerStyle !== salon` の場合にカード一覧を空にしたため、standard の TEST-3 は完了保存が成功しても押印処理へ進まなかった。これが報告されたカード条件での未付与を説明する。

2026-12-10の今回のオーナー指示を根拠に、この業種制限を外した。通常予約は有効カードに1予約1個。既存の `booking:<予約ID>` の鍵・元の記録の取消と復元・版とキュー世代の検査は維持する。停止カード・機能停止・所属違いの防止も維持する。再完了の復元書込みでは、書き込む直前にもカードが有効かSQLで照合し、同時のカード停止を守る。飲食台帳は既存の来店・会計、`restaurant:<予約ID>`、カードの枚数設定を維持する（来店・退店の契約は [飲食の融合2](v8-requirements/restaurant-fusion2-contract.md)）。

予約完了のマイルは同じ処理の最後で `booking_completed` を既存マイルキューへ積む。マイルの型未設定時の扱いは従来どおりとし、型の属性を推測して補わない。マイルルールを自動作成したり、予約受付ルールを予約完了ルールへ読み替えたりはしない。

## QA の「対象1・付与0・対象外1」

QA のルールは `booking_created`・`source=booking`・7マイル・対象条件なし。予約完了専用のルールではない。LIFF 予約受付の `register-liff-create.ts` → `awardActivityMileage` → `applyMileageRulesForEvent` → `enqueueMileageEvent` がイベントと適用版を保存する。加算は後続の `processPendingMileageEvents` で行う。公開後のイベントだけにその版を適用する契約は [マイル・行動スコア要件](v6-requirements/v6-17-mileage-score-requirements-draft.md) を参照。

ローカルの実SQLiteでQAと同じルールを公開し、LIFFが呼ぶマイル付与サービスを通すと、処理前に **対象1・付与0・対象外1、キュー pending**、キュー処理後に **対象1・付与1・対象外0、7マイル** を再現する。通知は送信予約までで外部へ送らない。予約完了・取消・再完了と予約受付イベントの再送を重ねても7マイルの1件のまま。

「対象外」は `getMileageEarningRulesV6` の `max(0, eligible - granted)` であり、条件不一致の確定理由ではない。処理待ち・停止中も含まれる。条件なしルールで付かないことを、この数字だけから条件判定の不具合と断定できない。

現行 `wrangler.staging.toml` の cron はトークン更新 `2-57/5 * * * *` とバナー生成 `*/2 * * * *` のみ。マイル加算がある `frequentHeavy`（`1-56/5 * * * *`）は登録されていない。`cron/scheduled.ts` は前二者をそれぞれ専用処理の後で終了する。従ってこの設定では通常の定期実行によるマイル加算には到達しない。検証環境の自動送信を制御する設定なので、この枝では変更しない。

**実際のQAイベントのキュー状態は未確認**。検証DBを読まない指示に従い、上記はコード・設定とローカル再現に基づく切り分け。特定のQA行が pending / failed / processed のどれか、配備されたcron設定も同じかは司令塔の確認が必要。QAルールは試験後に停止されているため、無断で再開・再処理しない。

司令塔に依頼する読み取り（秘密値・顧客本文を出さない）：

```sql
SELECT e.id, e.event_type, e.source, q.status, q.attempts,
       q.available_at, q.processed_at, q.applied_published_snapshot,
       CASE WHEN q.last_error IS NULL THEN 0 ELSE 1 END AS has_error,
       (SELECT COUNT(*) FROM mileage_ledger l
        WHERE l.engagement_event_id=e.id AND l.entry_type='grant') AS grants
FROM engagement_events e
LEFT JOIN mileage_event_queue q ON q.engagement_event_id=e.id
WHERE e.source='booking'
  AND e.source_event_id IN (
    '1444729a-81d5-4fcb-8619-82b64fab6dce',
    'booking:1444729a-81d5-4fcb-8619-82b64fab6dce'
  );
```

返してほしいものはイベント種別・キュー状態・試行回数・公開版番号・付与件数と、実配備のcron一覧。failed の場合のみ、司令塔がエラーを調べ、秘密値を除いたエラー分類を知らせる。pending なら検証の加算処理をどう実行するかは自動送信への影響も含め司令塔が判断する。

## 検証と引き渡し

修正前のHTTP試験で standard 等の自動押印が0となり失敗することを確認。修正後は業種別の完了・再処理・取消・再完了、停止カード、機能停止、同時完了、手押し分の維持、他店のカードの除外、マイルの公開版・重複防止を確認した。カード停止と再完了の競合も修正前に失敗することを確認し、修正後は合格。飲食の来店・会計とQRを含む関連5ファイル76試験が合格。Claudeの独立レビューと指摘対応後の再レビューでもコードの残指摘なし。

反映履歴の `#0000` とファイル名は司令塔がPR採番後に置き換える。push・PR・検証DB変更・コード配備はこの作業に含めない。検証環境での実操作は司令塔の反映後に新しいQA予約で再確認する。過去に処理済みとなった完了予約へは自動で遡及付与しない（この枝はDB書込み・履歴の補充を行わない）。

ローカルで実行したCI該当工程：Workerの型検査・lint・build・配備用成果物検査、LIFF入口のブラウザ8条件、セキュリティヘッダーと公開SDKのブラウザ検査、構成検査（違反0）、品質の差分検査、migration静的検査（652本合格）、bootstrap整合検査、ソース由来の見た目固定を防ぐ79試験と差分検査（追加0）、文書掲載・リンク検査、差分空白検査。既存のci-localツールはpush済みPRとHEADの一致が必須なので、push禁止のこの作業では利用していない。GitHubの必須ゲート全体が合格したという意味ではなく、司令塔のPR作成後に実CIを確認する。

最終差分を固定したWorker全体試験：1,408ファイル合格、17,294試験合格・想定内の失敗1件（計17,295）、終了コード0。全体試験中のソース変更はなく、開始・終了時のファイルハッシュ一致も確認。関連試験、型検査、lint、ビルドはレビューの指摘対応後の差分で合格。
