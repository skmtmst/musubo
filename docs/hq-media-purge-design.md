> 用途：統括メディア完全削除の設計（司令塔のQ1〜Q3判断と3点の回答を反映）。要件の正本ではない。確認日：2026-12-18（日本時間）。
> **今回の実装を記載。既定OFFを維持し、本番相当の測定と別系統レビューの採用判断まではONにしない。**

# 統括の非公開メディアの完全削除：対象を限定する方式

## 1. 今回の決定と境界

API確定版58f53bf5a0と815は変更しない。purge枝へはdc049149baで取り込み済み。816は未適用のため、この枝の実装時にだけ整理する。後で適用された816を再生成・変更する仕組みは作らない。全表を再生成するSQL/CIを撤去し、下記の限定した参照とfenceへ変更する。

完全削除は、自統括の `private/hq-media/<tenant>/` にある、一度も公開していない原本・旧版だけ。原本は全バナー参照元が削除されてゴミ箱から30日、旧版は90日以上を守る。`hq_media_publications` にactive/withdrawnを問わず記録がある物は保護し、原本のpublic_urlが空でない物も保護する。旧 `banner/`・`hq-media/`、店の `media/`、`hq-media-published/`、hq-templatesの素材は完全削除の対象外。

非公開の中身を読む `/api/hq/media/:id/content` は存在するが、統括の認可が必要で、公開URLではない。今回の判断に従い、一般の店の本文・送信履歴などへの自由な文字列を全検索する方式はやめる。統括の認可で原本のID・鍵を取得して永続化する経路を、下記のコード検査で把握する。これと異なる実経路が見つかったら、その実装へ進まず報告する。

`media_versions.published_at` はアップロード時にも設定される内部の版の確定日時であり、外部への公開の判定には使わない。実際の公開は公開台帳とpublic_urlで判定する。公開取消・再公開・店のAPI・店の掃除は今回の変更対象にしない。

## 2. 確認する表・列の一覧

この一覧は「読んで使う参照」「保護条件」「原本の所有台帳」を区別する。表名だけを許可して全列を読む方式にはしない。JSONは列を限定したうえで、ネストしたID・鍵・認可付き原本URLを照合する。アーカイブや旧版は読み飛ばさない。

| 表・置き場 | 読む列 | 所属と扱い | 現在の主な書き込み元 |
| --- | --- | --- | --- |
| media | id, line_account_id, r2_key, public_url | hq_mediaのtenantで所有を確認。同じ統括の別原本が同じ鍵を持てば保護。自分の原本行は所有台帳 | hq-media-upload.ts、banner-jobs.ts、packages/db/src/media/definitions-writes.ts |
| media_versions | id, media_id, r2_key, created_at, version_no | hq_mediaへjoin。同じ統括の別原本・別の保持対象版による同じ鍵の参照を保護。自分の削除対象だけを除く | 上記2経路、packages/db/src/media/definitions-writes.ts・uploads.ts |
| hq_media | id, tenant_id, media_id, source, archived_at | 所有と全別名を確認。存在しない仮のhq_media_versions表は作らず、版はmedia_versionsを使う | hq-media-upload.ts、hq-media-library.ts、813のバナー登録trigger |
| hq_media_publications | tenant_id, media_id, r2_key, source_key, state | 記録が1件でもあれば対象外。withdrawnも除外しない | hq-media-content.ts・hq-media-lifecycle.ts |
| hq_media_deliveries | hq_media_id, media_id, line_account_id | hq_mediaのtenantで絞る。独立コピーのID/鍵・初版・所属・読み取り専用の印を確認し、原本を直接使う/壊れている/欠けている記録なら保護。正しい独立コピーの受領票は使用中に数えない。店の実体・コピー行は消さない | hq-media-delivery.ts・hq-media-library.ts、813の配布trigger |
| banner_images | id, tenant_id, media_id, generation_id, parent_image_id, deleted_at | 有効な共有原本は保護。別原本の派生がparent_image_idで対象バナーを参照する場合も保護。自分と同じ原本の削除対象群だけは所有記録として扱う | packages/db/src/banner-generation.ts、banner-jobs.ts、hq-media-upload.ts、hq-banners.tsの複製 |
| banner_generations | tenant_id, id, status, reference_image_id, reference_images | 待機・生成中の参照は保護。完了済みscalar FKは同じ確定batchでNULLへ。JSONの参照・壊れたJSONは保護 | packages/db/src/banner-generation.ts、hq-banners.ts、banner-jobs.ts |
| banner_image_deliveries | banner_image_id, line_account_id, media_id | banner_imagesのtenantで絞り、店コピーへの独立した配布受領票か、原本に依存する記録かを確認。正しい独立コピーの受領票は使用中に数えない。店コピーのIDを原本と取り違えない | hq-media-delivery.ts、packages/db/src/banner-generation.ts |
| media_usages | media_id, ref_kind, ref_id | 原本IDで直接照合し、hq_mediaのtenantを確認。種類にかかわらず記録があれば保護 | packages/db/src/media/usage.ts・definitions-reads.ts・replacement.ts、hq-templates/template.ts |
| hq_template_versions | tenant_id, template_id, id, definition_json | 全ての版・フォームを含む全種別を対象にし、参照を持つJSONを読む | hq-templates/distribution.ts、packages/db/src/hq-templates.tsの版保存plan、folders.tsの複製・版復元 |
| hq_template_preflight_resolutions | tenant_id, template_version_id, source_id, target_id, item_kind | media等の参照解決IDを確認。指す版も上の一覧へ含める | hq-templates/distribution.ts、runtime-r2.ts、packages/db/src/hq-templates.ts |
| hq_template_preflights | tenant_id, template_version_id, status, text_override | 指している版と実行中の配布の整合を確認。text_overrideを画像の参照として解釈する経路があればその書き込みを登録し、未分類で通さない | hq-templates/distribution.ts、packages/db/src/hq-templates.ts |
| hq_template_owned_r2_keys | tenant_id, object_key, state, run_id | 共有原本の鍵が残っていれば保護。現行の店向けコピー用namespaceは独立コピーとして分類。staged/cleanup_pendingの配布は使用中として保留 | hq-templates/runtime-r2.ts、packages/db/src/hq-templates.ts |
| forms | id, fields, layout, on_submit_message_type, on_submit_message_content, og_image_url | form_accounts→line_accounts.tenant_idで絞る。統括のフォーム定義・複製元として使われる内容を確認する。回答データは読まない | hq-templates/form.ts・runtime-r2.tsのform plan、packages/dbのフォーム保存経路 |
| form_versions | form_id, fields, layout, on_submit_message_type, on_submit_message_content, og_image_url | 上記formの全版。フォームの版保存経路をコード検査へ含める | packages/db/src/forms/versions.ts |
| workflow_steps | scope_id, process_kind, subject_id, status, input_json, result_json | scope_id='tenant:<tenant>'、banner_generation/banner_quotaと統括テンプレートに関わる処理だけ。実行中や未知の結果は保護。自分の完了生成のimageId等は所有記録 | banner-jobs.ts、packages/db/src/workflow-steps.ts |
| R2の統括テンプレート定義 | key, etag、JSON本文、定義として読むcustomMetadata | hq-templates/<tenant>/の、コード検査で定義保存先と分類した領域。追加・削除・更新も最終manifest比較で検出 | hq-templates/authoring-media.ts・runtime-r2.ts、hq-media.ts・stream helper等のput/copy経路を調査・分類 |

所属を引くために、hq_templates（tenant_id/current_version_id）、banner_projects（tenant_id）、form_accounts（form_id/line_account_id）、line_accounts（id/tenant_id）もjoinする。この4表の全列・全行を文字列検索しない。

hq_media_trash・予約・削除ジョブ・通知は保持条件/進捗の台帳であり、使用先の本文としては検索しない。media_file_scans・audit_events・operation_auditは検査/監査として保持し、画像を使う側の参照には数えない。店のtemplates・messages_log・公開の送信履歴は走査しない。店へ渡す既存経路は新しいmedia/の実体とIDを作るため、原本を直接参照する経路とは分類を分け、コード検査と動作試験でその変換を守る。

**保存経路の分類**：表の各欄のうち、現在はprivate原本を受け付けない経路（hq-templatesの素材namespace等）は、除外する理由と拒否する試験を持たせる。単に「見つからなかった」として除外せず、コード検査で書き込み先を確定する。フォームの版の書き込みはpackages/db/src/forms/versions.ts:82にあり、その保存関数も検査へ接続する。

## 3. 漏れをコード側で検知する最小の見張り

`apps/worker/scripts/hq-media-writer-guard.ts` はTypeScript Compiler APIで関数・callback・SQL文字列・D1 prepare/plan・R2 put/copy/読取を解析する。HQのupload/library/content/delivery/storage/stream、banner、HQ template、対応DBのmedia/form/版保存を入口にし、製品ソース全体からprivate接頭辞・hq-templates接頭辞・hq_media/HqMediaRow・HQの対象HTTP入口も発見する。参照/鍵/定義を渡すlocal importのhelperも拾う。無関係なbilling等の全import閉包には広げない。

承認した関数ID・SQL保存先・関数のAST指紋を `hq-media-writers.json` に持つ。未知の関数、既存関数内の新しい表/列/metadata、別helperへの移動、動的なSQL/plan、computed/bound putは一覧/指紋の不一致で試験を落とし、保存先と参照計画をレビューしてから更新する。CIで自動的に一覧を増やす処理は付けない。R2の本体・コピーを扱う関数とR2読取の関数も対象にし、R2だけの定義保存/読取を追加すると失敗する。明示的なJSON.stringifyをputの本文に渡す経路は、一覧を更新しても拒否する（既存の画像の付随metadataは本文と区別する）。

これは任意のJSの全データフローの証明ではない。現在の保存関数を明示し、新しい保存処理や判定できないSQL経路を黙って既知としない最小の見張りである。対象外の新しい表を足すだけでは一覧は変わらない。静的な指紋だけを動作の証拠とせず、HQ登録・生成・配布・テンプレート/フォームの既存の動作試験と、限定した正本に参照を書いて実際に削除が止まる試験を併用する。

負の対照は、新しい関数/SQL先/列、generic plan、template SQL、別helper、computed/bound put、R2本文/metadata変更、R2定義readerの追加。正の対照は無関係な817相当のCREATE TABLE/ADD COLUMNと無関係な通常コードで、816を変更しないまま通す。新しい参照を増やす機能では、一覧と読取計画/fenceを同じ変更で見直す。

## 4. 限定した再確認とtransaction fence

- 816から約2300本の全表triggerとdirty台帳、生成script、reference-schema.jsonの全スキーマ比較と816再生成一致のCIを撤去した。将来の無関係な表/列から816を作り直さない。
- 参照の初期確認は16表の明示した列だけに絞り、最大4表ずつの小さなbatchとして途中の表番号を保存する。値をJSへ持ち出さず、各SQLはtenantで絞ったEXISTSを返す。破壊開始のbatchと最終確定batchの中で、同じ参照条件を全て評価し直す。dirtyの追記はしない。
- 大きな統括の定義/版を検索するSQLがD1の30秒に収まることはON前の条件。JSONの不正、読取不可、時間切れは未使用にせず保留する。途中の表番号を保存しても、最後の確認を飛ばさない。
- 同じ16表の明示した参照列に限り、INSERT/対象列UPDATEのtransaction fenceを32本置く。原本のID/鍵を参照する新しい書き込みは、削除中/開始済みmanualでは同じ書き込みtransactionで拒否する。全ての列/操作を見張らず、dirtyの行も増やさない。既存の原本/版/バナーに対する凍結も残す。
- fence名には対象表と参照列を含め、実行時はその限定したfenceの存在も確かめる。表と列があるだけで「fenceが適用済み」と解釈しない。無関係な追加列では名前は変わらない。参照列を本当に増やす将来の機能では、新しいmigrationで必要なfenceを追加し、適用済み816は変更しない。CIで816を再生成する仕組みはない。
- 完了済み生成のscalar FKは、COMMIT印がある同じbatch内でNULLにしてからバナーを削除する。R2後の失敗は通知し、3回でmanual。通常保留は1/3/10回目に知らせ10回でmanual。予算Proxy・リース・索引・完了行GC・P5・専用cron/既定OFFを維持する。
- 自分のCOMMIT印以外でfenceを迂回しない。fenceを故意に外して参照を増やした負の対照でも、最終batchの再確認が止めて通知へ残る。

## 5. R2は本体と独立コピーだけ

現在の正本のテンプレート/フォーム定義はhq_template_versions.definition_jsonとフォームのDB版である。調べたhq-templatesのputはauthoring-media.ts、runtime-r2.ts、hq-media.ts等の画像/動画本体・そのコピーであり、private原本を参照する定義だけをR2へ保存する実経路は確認されなかった。

司令塔の回答どおり、R2の定義の列挙/get/JSON解析/etag比較を削除した。新しい汎用lockも足さない。R2の本体/コピーの保存と読取の関数は§3の見張りへ含める。今後R2だけへ定義を書く実経路が見つかれば、その実装と採用を止めて報告する。

## 6. ON前の条件とQ2の測定

[Cloudflare D1公式制限](https://developers.cloudflare.com/d1/platform/limits/)（2026-11-30更新を12/18確認）はPaid1000/Free50 queries per invocation。db.batch()はstatement数とは別に1 call=1 queryで、個別SQLとbatch全体は30秒以内。この公式枠の半分以下を採用上限にしている。

専用cron `3-58/5 * * * *`、Paid400/Free20、R2操作の上限、`HQ_MEDIA_PURGE_ENABLED="false"` とD1_PLAN="free"は維持する。前の「Paid415queries」等の結果を新方式の性能の証拠には使わない。新方式の合成試験の回数と実D1の測定は区別する。

ON前に、対象統括の原本/版・バナー・定義/版・フォームが本番相当の量のときに、(a)1件が完了するまでの期間と起動数、(b)入力の増加件数と処理済み件数/日、保留の回数/滞留、(c)HQ定義・バナー等の保存のp50/p95/最大の遅れ、(d)最終batchのSQL/全体時間とD1/R2回数、(e)書き込み競合/失敗と保留の再試行を測る。既存の保持期限処理への影響も確認する。

全表dirtyの増加件数・全統括の送信履歴へのtrigger負荷の測定は、今回dirtyを撤去するため不要になる。代わりに残す限定的なfence/凍結triggerの負荷を測る。期間中ずっと保存が続いても消してよい対象を処理しきれるか、最終確認が時間切れで永久に保留にならないかを確認し、別系統レビューと司令塔の採用判断が済むまでONにしない。

## 7. 3点の決定と後日の別件

- 保存途中の予約のR2実体は今回の完全削除から外す。保存失敗時に実体なしをheadで確認できた予約行だけを解放する既存のabandonHqMediaは維持する。**private側に実体が残るPURGE_DEFERRED予約は統括容量に残り、回収は後日の別件**（ローンチ前なので司令塔了承済み）。店のmedia/の残存コピーはP5どおり台帳/実体を保持し統括容量から除外する。
- 配布はA。正しい独立コピー（新しいID/鍵・所属・初版とreadonlyの確認）は原本の使用中に数えず、店のコピーとreadonlyの印を残す。ID/鍵が欠ける/不正、原本と同じID/鍵、コピーの所属や初版/readonlyが確認できない行は原本を保護する。
- R2だけの定義保存は実在する経路として示された指摘ではなかった。DBの正本だけを照合し、R2だけの定義を追加しないことを関数の見張りで守る。etag比較や汎用lockは追加しない。

この3点の未決定は解消した。残るのは別系統レビューと、ON前の実D1の期間・増え方・保存の遅れ・最終SQLの時間の測定。店の30日ゴミ箱/90日旧版の自動掃除と、公開済みコピー/予約残骸の完全削除は後日の別件のまま。
