> 文書：むすぼん（右下の案内役）のコード案内｜区分：今の説明｜最終確認：2026-12-26（日本時間）

# むすぼん（ムスボット）：コードの入口

画面の右下に住み、使い方の質問に、用意した回答で答える案内役です。機能の名前は「ムスボット」、キャラの名前は「むすぼん」。動きの決まりは [BEHAVIOR.md](BEHAVIOR.md)。

## 置き場所

外枠に1つだけ置きます。画面側は置きません。

- PC：[components/app-shell.tsx](../../components/app-shell.tsx)
- 電話（`/m`）：[components/mobile/mobile-shell.tsx](../../components/mobile/mobile-shell.tsx)
- 問い合わせページの受け取り口：[v8/hq/support.tsx](../hq/support.tsx)

## 外に見せる名前

- [index.ts](index.ts)：`MusubotHost`
- [inquiry/index.ts](inquiry/index.ts)：`useInquiryDraft`・`stageInquiry`・`takeInquiry`

## 中身

| 役目 | ファイル |
|---|---|
| 出す・隠す・開く・たたむ | [host.tsx](host.tsx)・[widget.tsx](widget.tsx)・[screens.ts](screens.ts) |
| 会話 | [chat-panel.tsx](chat-panel.tsx)・[use-musubot-chat.ts](use-musubot-chat.ts)・[conversation.ts](conversation.ts) |
| 会話からほかの画面・問い合わせへ進む | [use-destinations.ts](use-destinations.ts) |
| ボタンを指して聞く | [point-overlay.tsx](point-overlay.tsx)・[pressed-element.ts](pressed-element.ts) |
| 居場所 | [surroundings.ts](surroundings.ts)・[placement.ts](placement.ts) |
| 回答を選ぶ | `answers/`（言葉の近さと意味で探す。AIや外部のサービスは使わない）。意味の辞書は [meanings.ts](answers/meanings.ts)、ひらがなや変換まちがいは [words.ts](answers/words.ts)、お店の人が打つ言葉の一覧は [spoken-words.json](answers/data/spoken-words.json)（画面には出ない）、「何の話ですか？」のまとまりは [topics.ts](answers/topics.ts)、店の型は [current-style.ts](current-style.ts) |
| 回答と説明の文 | `answers/data/questions.json`・`answers/data/buttons/*.json`・`answers/data/unexplained-buttons.json`（まだ説明の無いボタン。`musubot:check --sync` が作る） |
| キャラの形と動き | `character/`（目と歯の値は `character/design.ts` の1か所） |

## 新しいボタンや機能を作った時

`pnpm musubot:check` で、説明のもれと、働きが変わって見直しが要る説明が一覧で出ます。書き足し方は [scripts/musubot/README.md](../../../../../scripts/musubot/README.md)。同じPRに説明も入れると、配備と同時に答えも新しくなります。
