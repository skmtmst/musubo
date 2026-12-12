> 用途：既存資産を選ぶ窓のフォルダ対応調査と修正範囲。区分：実装の説明（要件の正本ではない）。確認日：2026-12-12。

# 既存資産を選ぶ窓とフォルダ

調査元は列車S2 `4e6fdb9184`。Lark `2fa55a1e`、デザイン点検DS-013の横展開。元のテンプレート選択窓と予約関連の2窓を同じ窓として数えない。

[呼出し単位の一覧](picker-folders-inventory.tsv)は、管理画面の製品TSXから選択部品を抽出した表。行数は呼出し数であり、画面数・独立した窓の数・実画面検証済み数ではない。件数・並び・固定の状態・期間・レイアウト・フォルダそのものを選ぶ欄は除外する。共通部品内部の呼出しも含み、種類が動的な欄は以下の集約表と突き合わせる。ソースの接続だけでブラウザ検証の成功とは扱わない。

| 選ぶ物 | 主な画面・入口 | 共通部品 | フォルダAPI・所属 | 調査と対応 |
| --- | --- | --- | --- | --- |
| メッセージテンプレート | 受信箱、一斉配信、シナリオ、フォーム、流入経路、予約のお知らせ、飲食店のフォロー | EntityKindField／EntitySelect／EntityPickerDialog、受信箱のTemplatePickerView | `/api/folders?kind=template`、候補の`folderId` | 既存のフォルダ接続を維持。カルーセルの候補生成で落としていた所属を保持し、共通窓へ接続 |
| コンテンツ（クーポン、リサーチ等） | 一斉配信、流入経路のクーポン、統括配信、フォロー | EntitySelect／EntityPickerDialog | `/api/broadcast-message-assets/folders`、素材の`folderId` | 専用APIを共通窓へ接続。店の素材と統括の共有素材を分け、混在するテンプレート窓では両方のフォルダを渡す |
| 回答フォーム | メニューのボタン、シナリオ、タグ検索、共通アクション | EntityKindDialog／EntityRemoteField／EntitySelect | `/api/folders?kind=form`、候補の`folderId` | 既存のフォルダ選択を維持 |
| リッチメニュー | 公開するメニュー、初期設定、公開終了後の戻し先、共通アクション | EntitySelect／EntityKindField | `/api/folders?kind=rich_menu`、グループ一覧の`folderId` | 公開窓の候補の所属を保持。初期設定は既存の候補集合を保ってグループ一覧から所属を補う |
| タグ | 友だち、受信箱、条件、フォーム、シナリオ、メニュー、流入経路 | TagPickerField／EntityKindPickerField／EntitySelect | `api.tagGroups.list`、タグの`groupId` | 専用の付与可否・権限を維持。質問編集の候補生成で所属を落とさない |
| シナリオ | 配信先、検索条件、アクション、質問編集 | EntityKindField／EntitySelect | `/api/folders?kind=scenario`、候補の`folderId` | 既存接続を維持。質問編集で所属を落とさない |
| リマインダ・イベント | フォーム、シナリオ、動きの対象 | EntityKindField／EntityRemoteField | `/api/folders?kind=reminder`／`event`、候補の`folderId` | 既存接続を維持 |
| 友だち情報欄 | 回答の保存先、フォームの動作、条件、タグ検索、情報欄移行、リマインダの基準日、シナリオ・質問、遠隔選択 | EntityPickerField／EntitySelect／EntityRemoteField | `/api/folders?kind=friend_field`、情報欄一覧の`folderId` | 種類を共通定義へ追加。フォーム・シナリオ・質問・遠隔取得で落としていた所属を保持 |
| 共通情報 | シナリオの代入、フォームの差し込み元、編集対象選択 | EntitySelect／EntityPickerDialog | `/api/folders?kind=common_var`、共通情報一覧の`folderId` | 種類を追加。素の選択欄を共通窓へ移し、所属を保持 |
| ルール・成果地点 | 押した時の動作などの遠隔選択 | EntityRemoteField | `/api/folders?kind=automation`／`conversion`、候補の`folderId` | 種類を追加。遠隔取得の変換で落としていた所属を保持 |
| 流入経路 | ダッシュボードQR、リンク詳細の転送先、広告の結び付け | EntitySelect | 汎用種別名はあるが、経路の所属列・所属APIはない | フォルダ機構なし。ジャンルとは別。誤った汎用フォルダ接続はしない。今回の予約メニュー用の別枝にも含めない |
| 登録メディア | 写真・動画を使う各画面、ウェビナー動画 | MediaPickerDialog／EntityPickerWindow／EntitySelect | `/api/folders?kind=media`、候補の`folderId` | 共通メディア窓は既にフォルダで絞れる（専用表示・アップロードを保持）。動画の選択欄にも同じ分類を接続 |
| 共通アクション・送信先 | 自動化、タグ連動、配信後、ウェビナー、Webhook | ResourceSelect／EntityKindField／ActionList | フォルダAPIあり。既存の候補APIへ所属情報を補足 | 候補集合・権限・店境界を保ったまま、取得結果へフォルダ所属を追加。メニューのページIDと共通アクションの版IDは変えない |
| 統括のテンプレート・配布元 | 統括一括配信、テンプレート、配布 | HqTemplatePicker／HqBroadcastSourcePicker／SourcePickerDialog | 統括カタログ・配信元の専用フォルダAPI | 既存の専用フォルダ選択を維持。店のフォルダと混ぜない |
| アカウント | 統括配信、配布、所属・移行・送信者 | HqAccountPickerDialog／HqAccountPickerField／EntitySelect | アカウントの専用フォルダAPI。一般の候補一覧とは情報が異なる | 統括配布の取得処理を共通化し、一般の所属・移行などでも同じ分類を接続。元の候補集合にだけ所属情報を補い、候補を増やさない。運営の契約者専用LINE候補は他テナント向けで、現在の統括の分類APIと範囲が異なるため対象外（別テナントの分類を引かない） |
| 問い合わせ返信テンプレート | 運営の問い合わせ返信 | SupportTemplatePicker | 運営返信カタログの専用フォルダ | 既存のフォルダ選択を維持 |
| スタッフ・店・卓・コース・設備・保存した検索・スタンプカード等 | 予約、飲食、検索、来店スタンプ | EntitySelect／EntityPickerFieldなど | 対応する汎用フォルダ種別・所属がない物がある | 既存の選択動作を維持。フォルダ名を推測して作らない。カテゴリや保存条件をフォルダ扱いしない |
| 予約メニュー・追加メニュー | 営業時間、スタッフ登録、予約作成・編集、フォーム、追加メニュー | EntitySelect（booking_menu）／EntityPickerField | 現状はフォルダの仕組みが無い（`category_label`は別の文字列） | この枝では変更しない。次節の別枝で追加する |

## 予約メニューは別枝で追加する

12-12のオーナー判断は案A（ほかの資産と同じフォルダ）。`codex/kenta-booking-menu-folders-1212`を同じS2から作る。

- 共通の`folders`へ予約メニュー種別を追加し、予約メニューへ所属を保存する。所属なしの既存メニューは未分類のままにする。既存カテゴリの値・見え方・用途は変えない。
- 既存のフォルダ一覧・作成・更新・削除、所属更新、メニューの取得・保存・版保存で、店の境界、権限、同時保存の検査をそろえる。共通の所属管理表を使えるか、メニューの列を足すかは現行DBの契約を確認して決める。
- 画面は予約メニュー一覧のフォルダ列、予約・追加メニューの選択窓とその利用側へ接続する。カテゴリをフォルダ代わりに使う案Bは採用しない。
- migrationは最新開発枝と公開中PRの両方から採番し、必要ならbootstrapも更新する。DB適用・配備・push・PRは行わない。

## 確認方法

共通窓の操作試験で、フォルダ絞り込み、未分類、空のフォルダ、選択、取消、選び直し、取得失敗後の再取得、権限変更を確認する。候補取得の試験では情報欄・ルール・成果地点の所属保持を確認する。型・lint・ビルド・品質と1152／1440の実画面確認は、最終の作業報告へ結果と証拠を記録する。
