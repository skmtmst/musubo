> 用途：PR #577 の CI 失敗の原因と再確認結果｜区分：調査記録（要件の正本ではない）｜確認日：2026-12-19

# タグ画面の見張りと CI の失敗の切り分け

## 調べた版

- PR #577、Required PR gate [run 50364672214](https://github.com/skmtmst/musubo/actions/runs/50364672214)。PR の HEAD は `bfb922a3d053ebf915f605947f650598713f416a`。
- 検査開始前と終了後に再取得した本線は `d32c0246e3ee6b5c93a2ff053dcc78b9ee4af21f`。通常 merge 済みで、再取得後の merge も `Already up to date`。履歴改変・push はしていない。
- CI が組み立てた成果物の記録 SHA は `e18f5053c2103a632b0a6ccccd41ca321d7a2cde`（本線と PR HEAD の通常 merge）。製品・模擬 API・behavior workflow は作業枝と同じ。

## 1回目の失敗

`Admin behavior tests (1/4)` の予約の試験1件だけが失敗した。

- 試験：`src/v8/restaurant/reservations/edit-save-errors.test.tsx` の「未連携店舗でスタッフが予約固有のその他を保存し、台帳から開き直しても札として再表示する」。
- 426行の同期的な `getByRole('button', { name: '一覧', exact: true })` で、ボタンを見つけられなかった。保存後に待つ「予約台帳のその他操作」はヘッダーにも残り、本文は再取得中の骨組みになっていた。ヘッダーの存在は本文の読み込み完了を保証しない。
- 同一 PR・同一 SHA の2回目は、この shard 全体が成功した（job `155407082009`）。
- 本線に入った #576 の [Admin 1/4](https://github.com/skmtmst/musubo/actions/runs/50331557986/job/155260911699) も成功している。
- この試験と予約の製品コードに PR #577 の差分はない。Vitest の収集先は `src/**/*.test.ts(x)` で、今回のブラウザ用 `.mjs` を実行・import していない。

## 2回目の失敗

4つとも、試験の実行前の `actions/checkout` で Git が終了128になった。依存の導入、成果物の復元、試験本体はすべて skipped。試験名を挙げられる段階まで進んでいない。

| shard | job | 取得時の失敗 |
|---|---|---|
| 1/8 | 155423057380 | github.com:443 に接続できない（3回とも失敗） |
| 2/8 | 155423057281 | 接続できない、接続のリセット、early EOF |
| 4/8 | 155423057203 | HTTP/2 CANCEL、early EOF、invalid index-pack output |
| 7/8 | 155423057511 | 接続のリセット、TLS受信エラー、early EOF |

`V8 behavior guard`（job `155433798604`）は、上記の失敗を集約して落ちた。別の画面試験の失敗ではない。

同じ PR の1回目では、V8 shard 1/2/4/7 はすべて成功していた。本線の直近の [post-merge run 50341576648](https://github.com/skmtmst/musubo/actions/runs/50341576648) でも、4つとも成功している。

## 変更の影響範囲

- `browser-env.mjs` の既存処理への変更は、省略可能な引数と `onPageCreated?.(page)` の追加だけ。渡さなければ呼び出しは起きない。
- `presentation-ready.mjs` と `presentation-audit.mjs` は inventory で使う。V8 behavior workflow はこの2つを呼ばない。
- `required-pr-gate.yml` の変更は、独立した速い見張りに `presentation-ready.test.mjs` を追加したもの。Admin 1/4 と V8 shard の既存コマンドは変えていない。
- したがって checkout の通信失敗は今回の実装の故障ではない。予約の失敗も、同じコードの再試行で成功し、共有コードの読込経路にも今回の変更がないことから、既存の非同期な描画待ちの揺れと判断する。
- 失敗の除外、許可一覧、タイムアウト延長、checkout の設定変更は加えない。

## 手元の再確認

CI と同じ Node 22.23.4、同じ試験コマンドを使い、実行数の見張りも維持する。実行OSは手元が macOS、CI が Ubuntu で異なる。成果物は上記 SHA と11,680ファイルのハッシュを検証して専用の一時フォルダへ復元した。

- `onPageCreated` 省略時の比較：本線版と PR 版を実 Chromium で実行。`stable` の有無と模擬 API の有無の4組すべてで、初期化呼出しの記録・認証の保存値・遷移・HTML・CSS・フォント待ちが一致した。通常の待機時間の既定値も比較した。
- 予約試験の単体：39件成功。
- Admin 1/4 全体：979ファイル・6,913件すべて成功（636.38秒）。コマンドは `pnpm --filter web exec vitest run --config vitest.config.ts --shard=1/4`。
- 手元で最初に出たAPI試験5件の失敗は、Node 26用の SQLite バイナリ（ABI 147）を Node 22（ABI 127）で読もうとした環境不整合だった。`pnpm --filter worker rebuild better-sqlite3` を Node 22 で行い、対象2ファイル5件と Admin 1/4 全体で成功を確認した。製品・SQL・試験の期待値は変えていない。
- 型：`pnpm typecheck:scripts` 成功。
- 品質：`pnpm quality:check --base d32c0246e3ee6b5c93a2ff053dcc78b9ee4af21f` 成功。
- B-273：同じ本線 SHA を基準に新規0件。
- 文書・差分：成功。

V8 1/2/4/7 は、[CI の区分定義](../.github/workflows/v8-behavior-shard.yml)から対象のコマンドと実行数チェックをそのまま取り出し、8788番の自分の模擬 API と4310番の自分の配信サーバーで順番に実行する。全4区分の14ステップが終了0で成功し、実行数チェックもすべて通った。

| 区分 | ステップ数 | TAP試験の成功数 | 所要時間 |
|---|---:|---:|---:|
| 1/8 | 1 | 2 | 983.22秒 |
| 2/8 | 1 | 2 | 993.54秒 |
| 4/8 | 2 | 92 | 732.20秒 |
| 7/8 | 10 | 308 | 871.62秒 |

TAP試験は合計404件。TAP形式ではない待ち行列・予約プレビューの確認も、専用の出力・レポートの実行数チェックを通した。省略したステップや失敗の除外はない。

## 結論

今回の実装への追加修正は不要。製品・見張り・workflow のコードは変えず、この記録・文書の目次・反映履歴だけをコミットする。CI の再実行と push は司令塔が行う。予約試験の非同期待機の揺れ自体は、この枝では変更していない。
