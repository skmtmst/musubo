import { videos } from "./content.mjs";
import { escapeHtml as e } from "./escape.mjs";

/** 業種ごとの紹介動画のページ。 */
export function videosBody() {
  const items = videos
    .map(
      ({ name, file }) =>
        `<section><h2>${e(name)}</h2><video src="/mihon/${file}.mp4" poster="/mihon/${file}.jpg" aria-label="${e(name)}の紹介動画（音声なし）" width="960" height="600" muted loop playsinline controls preload="none"></video></section>`,
    )
    .join("\n");
  return `<div class="videos"><h1>スタイルごとの動画</h1><p>ホテルの動画は準備中です。</p><div class="vs">
${items}
</div></div>`;
}
