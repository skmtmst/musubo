import { kinds, videos } from "./content.mjs";
import { escapeHtml as e } from "./escape.mjs";

// 業種の一覧に無い「標準」は、いま選べる
const soon = (name) => kinds.some((kind) => kind.name === name && !kind.ready);
const names = (list) => list.map((name) => e(name)).join("・");

/** 業種ごとの紹介動画のページ。 */
export function videosBody() {
  const items = videos
    .map(
      ({ name, file }) =>
        `<section><h2>${e(name)}${soon(name) ? "<small>準備中</small>" : ""}</h2><video src="/mihon/${file}.mp4" poster="/mihon/${file}.jpg" aria-label="${e(name)}の紹介動画（音声なし）" width="960" height="600" muted loop playsinline controls preload="none"></video></section>`,
    )
    .join("\n");
  const ready = videos.map(({ name }) => name).filter((name) => !soon(name));
  return `<div class="videos"><h1>スタイルごとの動画</h1><p>いま選べるのは、${names(ready)}です。ほかのスタイルは準備中で、動画は先にお見せするものです。ホテルは動画も準備中です。</p><div class="vs">
${items}
</div></div>`;
}
