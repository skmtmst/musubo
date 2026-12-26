# AI の入力を開く

AI のアプリが渡したリンク（`/ai-input`） を開くと、いつもの画面が、欄の埋まった形で開く。

- 入口：[app/ai-input/page.tsx](../../app/ai-input/page.tsx) → [open.tsx](open.tsx)
- 進行役：[runner.ts](runner.ts)。欄へ入れ、人の保存を1回だけ通し、続きを開く
- 欄への入れ方：[page-driver.ts](page-driver.ts)。画面ごとの順番は [screens/](screens)
- 画面と欄の決まりは `packages/shared/src/ai-input`。Worker の検査と同じ物を読む
- 動き：[BEHAVIOR.md](BEHAVIOR.md)

画面の欄の名前や id を変えたら、screens の入れ方も直す。

試験：[runner.test.tsx](runner.test.tsx)、保存の口は [save-calls.test.ts](save-calls.test.ts)
